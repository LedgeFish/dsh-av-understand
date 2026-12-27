/**
 * Engine client: owns the local sherpa-onnx worker process and talks to it over loopback HTTP.
 * One worker per plugin; native inference blocks the worker's event loop, so the Host queues jobs
 * and streams progress lines back to the pipeline.
 */
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { SttError, toSttError } from './errors.js';
import { startProcess } from './process.js';

/** Drain an IncomingMessage to a string. @param {import('node:http').IncomingMessage} res */
async function readAll(res) {
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** @typedef {{ type: 'progress', done: number, total: number } | { type: 'done', segments: any[] } | { type: 'error', error: { code: string, message: string } } } AsrLine */

export class EngineClient {
  /**
   * @param {{ spawn: import('./process.js').SpawnFn, workerPath: string, cwd: string, log?: (msg: string, err?: unknown) => void, readyTimeoutMs?: number, idleMs?: number }} options
   */
  constructor(options) {
    this.spawn = options.spawn;
    this.workerPath = options.workerPath;
    this.cwd = options.cwd;
    this.log = options.log ?? (() => {});
    this.readyTimeoutMs = options.readyTimeoutMs ?? 60_000;
    // H-1: every engine request gets a generous default bound. Long ASR may legitimately run for
    // minutes, but a stuck worker must never hold the serial job queue forever. Per-request
    // timeoutMs (or audio.js stage constants) can override this; 0 disables the timer.
    this.requestTimeoutMs = Number.isFinite(options.requestTimeoutMs) && options.requestTimeoutMs > 0 ? options.requestTimeoutMs : 30 * 60_000;
    this.idleMs = options.idleMs ?? 15 * 60_000;
    /** @type {import('./process.js').Proc | undefined} */
    this.proc = undefined;
    /** @type {{ port: number, token: string } | undefined} */
    this.ready = undefined;
    /** @type {Promise<{ port: number, token: string }> | undefined} */
    this.starting = undefined;
    /** @type {AbortSignal[]} caller signals attached to the in-flight start */
    this.startSignals = [];
    /** @type {(() => void) | undefined} derived-abort hook shared by the tracked caller signals */
    this.callerAbort = undefined;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.idleTimer = undefined;
    /** @type {number} in-flight request() calls; the idle stop only arms when this is 0 */
    this.activeRequests = 0;
    this.lastStderr = '';
    this.state = 'stopped';
  }

  /** @returns {{ state: string, busy?: boolean, port?: number }} */
  status() {
    return {
      state: this.state,
      ...(this.state === 'ready' ? { busy: this.activeRequests > 0 } : {}),
      ...(this.ready ? { port: this.ready.port } : {}),
    };
  }

  /**
   * Make sure a ready worker exists. Concurrent callers share one start: a caller's own abort
   * fails only its own await, and the start itself is cancelled only once every caller that
   * joined it has aborted (a plain shared signal would let the first canceller kill the rest).
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ port: number, token: string }>}
   */
  async ensure(signal) {
    if (this.ready && this.proc) return this.ready;
    if (signal?.aborted) throw toSttError(signal.reason ?? new Error('aborted'), 'job/cancelled');
    if (!this.starting) {
      // Derived signal: fires only when every tracked caller signal has aborted.
      const controller = new AbortController();
      this.callerAbort = () => { if (this.startSignals.every((s) => s.aborted)) controller.abort(); };
      if (signal) this.startSignals.push(signal);
      for (const s of this.startSignals) s.addEventListener('abort', this.callerAbort);
      this.starting = this.start(controller.signal).finally(() => {
        for (const s of this.startSignals) s.removeEventListener('abort', this.callerAbort);
        this.startSignals = [];
        this.starting = undefined;
        this.callerAbort = undefined;
      });
    } else if (signal) {
      // Late joiner (M2): track the signal and wire the same derived-abort hook, so a start
      // whose every caller has aborted still cancels — including when this caller aborts last.
      this.startSignals.push(signal);
      signal.addEventListener('abort', this.callerAbort);
    }
    if (!signal) return this.starting;
    // This caller's await rejects on its own cancel even while the shared start keeps going.
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(toSttError(signal.reason ?? new Error('aborted'), 'job/cancelled'));
      if (signal.aborted) { onAbort(); return; }
      const settle = (/** @type {(v: any) => void} */ fn) => (/** @type {any} */ v) => { signal.removeEventListener('abort', onAbort); fn(v); };
      signal.addEventListener('abort', onAbort, { once: true });
      this.starting.then(settle(resolve), settle(reject));
    });
  }

  /** @param {AbortSignal} [signal] */
  async start(signal) {
    signal?.throwIfAborted();
    this.state = 'starting';
    const token = randomBytes(32).toString('hex');
    const proc = startProcess(this.spawn, [process.execPath, this.workerPath], {
      cwd: this.cwd,
      env: { DSH_STT_WORKER_TOKEN: token, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = proc;
    this.lastStderr = '';
    let stderr = '';
    proc.stderr?.on('data', (/** @type {Buffer} */ d) => { stderr += d.toString('utf8'); if (stderr.length > 8000) stderr = stderr.slice(-8000); this.lastStderr = stderr; });
    const exited = () => {
      if (this.proc === proc) { this.proc = undefined; this.ready = undefined; this.state = 'stopped'; }
    };
    proc.done.then(exited, exited);
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      let settled = false;
      const fail = (/** @type {Error} */ e) => { if (!settled) { settled = true; cleanup(); reject(e); } };
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        proc.stdout?.off('data', onData);
      };
      const onAbort = () => fail(toSttError(signal?.reason ?? new Error('aborted'), 'job/cancelled'));
      const timer = setTimeout(() => fail(new SttError('engine/start-failed', 'the local engine did not become ready in time', { details: { stderr: stderr.slice(-2000) } })), this.readyTimeoutMs);
      const onData = (/** @type {Buffer} */ d) => {
        buf += d.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.port === 'number') {
            settled = true;
            cleanup();
            resolve(parsed.port);
          }
        } catch { /* not the ready line */ }
      };
      proc.stdout?.on('data', onData);
      signal?.addEventListener('abort', onAbort, { once: true });
      proc.done.then((o) => fail(new SttError('engine/start-failed', `the local engine exited before it was ready (code ${o.code ?? o.signal})`, { details: { stderr: stderr.slice(-2000) } })), fail);
    }).catch(async (e) => {
      proc.kill();
      exited();
      throw e;
    });
    signal?.throwIfAborted();
    this.ready = { port, token };
    this.state = 'ready';
    this.log(`engine ready on 127.0.0.1:${port}`);
    return this.ready;
  }

  /** Terminate the worker (plugin unload or explicit stop). */
  async stop() {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const proc = this.proc;
    this.proc = undefined;
    this.ready = undefined;
    this.state = 'stopped';
    if (proc) {
      proc.kill();
      await proc.done.catch(() => {});
    }
  }

  /** Tear the worker down after `idleMs` without traffic: native inference holds real memory, and a fresh start is cheap. */
  scheduleIdleStop() {
    clearTimeout(this.idleTimer);
    if (!this.proc) return;
    this.idleTimer = setTimeout(() => { void this.stop(); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  /**
   * Run one engine request with idle tracking: the worker is recycled only once no request
   * is in flight and `idleMs` has passed.
   * @template T
   * @param {string} path
   * @param {any} body
   * @param {{ signal?: AbortSignal, onProgress?: (ratio: number, extra?: Record<string, any>) => void, timeoutMs?: number }} [options]
   * @returns {Promise<T>}
   */
  async request(path, body, options = {}) {
    clearTimeout(this.idleTimer);
    this.activeRequests += 1;
    try {
      return await this.send(path, body, options);
    } finally {
      this.activeRequests -= 1;
      if (this.activeRequests === 0) this.scheduleIdleStop();
    }
  }

  /**
   * @template T
   * @param {string} path
   * @param {any} body
   * @param {{ signal?: AbortSignal, onProgress?: (ratio: number, extra?: Record<string, any>) => void, timeoutMs?: number }} [options]
   * @returns {Promise<T>}
   */
  async send(path, body, options = {}) {
    const { signal, onProgress } = options;
    const timeoutMs = Number(options.timeoutMs ?? this.requestTimeoutMs);
    const controller = new AbortController();
    const requestSignal = controller.signal;
    let timedOut = false;
    let timer;
    const onExternalAbort = () => controller.abort(signal?.reason ?? new Error('aborted'));
    if (signal) {
      if (signal.aborted) throw new SttError('job/cancelled', 'cancelled');
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new SttError('engine/request-timeout', `local engine request timed out after ${timeoutMs}ms (${path})`));
      }, timeoutMs);
      timer.unref?.();
    }
    const transportFailure = (e) => {
      let err;
      if (timedOut) {
        const reason = requestSignal.reason;
        err = reason instanceof SttError ? reason : new SttError('engine/request-timeout', `local engine request timed out after ${timeoutMs}ms (${path})`);
      } else if (signal?.aborted) {
        err = new SttError('job/cancelled', 'cancelled');
        if (signal.reason !== undefined) err.cause = signal.reason;
      } else {
        err = toSttError(e, 'engine/request-failed');
      }
      if (err.code !== 'job/cancelled') err.details = { ...(err.details ?? {}), stderr: this.lastStderr.slice(-2000) };
      // A timed-out or cancelled native request may still be blocked inside the worker. The only
      // reliable way to stop it is to drop the child process; the next request lazily respawns a
      // fresh worker and reloads cached models. This applies to /asr and /vad too, not only /diarize.
      void this.stop();
      return err;
    };
    let res;
    let removeResAbort;
    try {
      let port; let token;
      try { ({ port, token } = await this.ensure(requestSignal)); }
      catch (e) { throw transportFailure(e); }
      const payload = JSON.stringify(body);
      // Deliberately node:http instead of fetch: undici caps headers and body waits at 300s. The
      // explicit timeout above (and the caller signal) are the single cancellation policy for all
      // endpoints; both destroy the HTTP request and recycle the worker through transportFailure.
      try {
        res = await new Promise((resolve, reject) => {
          const req = httpRequest(
            {
              host: '127.0.0.1', port, path, method: 'POST',
              headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: `Bearer ${token}` },
            },
            resolve,
          );
          req.on('error', reject);
          const onAbort = () => req.destroy(requestSignal.reason ?? new Error('aborted'));
          if (requestSignal.aborted) onAbort();
          else requestSignal.addEventListener('abort', onAbort, { once: true });
          // 'close' fires on completion, destroy and error alike: drop the listener there so a
          // long-lived job signal does not accumulate one abort entry per request.
          req.on('close', () => requestSignal.removeEventListener('abort', onAbort));
          req.end(payload);
        });
      } catch (e) { throw transportFailure(e); }
      const onResAbort = () => { try { res.destroy(requestSignal.reason ?? new Error('aborted')); } catch { /* already closed */ } };
      if (requestSignal.aborted) onResAbort();
      else requestSignal.addEventListener('abort', onResAbort, { once: true });
      removeResAbort = () => requestSignal.removeEventListener('abort', onResAbort);
      res.once?.('close', removeResAbort);
      if (res.statusCode !== 200) {
        let text;
        try { text = await readAll(res); } catch (e) { throw transportFailure(e); }
        let parsed;
        try { parsed = JSON.parse(text); } catch { parsed = undefined; }
        if (parsed?.error) throw new SttError(parsed.error.code ?? 'engine/failed', parsed.error.message ?? 'engine error', { details: parsed.error.stack });
        throw new SttError('engine/request-failed', `engine responded ${res.statusCode}: ${text.slice(0, 500)}`);
      }
      const type = String(res.headers['content-type'] ?? '');
      // Stream shape decides, not the callbacks: ndjson answers are consumed line by line even when
      // nobody listens to progress, while a plain-JSON answer parses in one shot.
      if (!type.includes('ndjson')) {
        let text;
        try { text = await readAll(res); } catch (e) { throw transportFailure(e); }
        let parsed;
        try { parsed = text ? JSON.parse(text) : {}; } catch (e) { throw transportFailure(e); }
        if (parsed?.error) throw new SttError(parsed.error.code ?? 'engine/failed', parsed.error.message ?? 'engine error');
        return /** @type {T} */ (parsed);
      }
      const decoder = new TextDecoder();
      let buf = '';
      let done;
      let failure;
      try {
        for await (const chunk of res) {
          buf += decoder.decode(chunk, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            let parsed;
            try { parsed = JSON.parse(line); } catch { continue; }
            if (parsed.type === 'error') failure = new SttError(parsed.error?.code ?? 'engine/failed', parsed.error?.message ?? 'engine error');
            else if (parsed.type === 'done') done = parsed;
            else if (parsed.type === 'progress' && parsed.done != null && parsed.total > 0) onProgress?.(parsed.done / parsed.total, { unit: parsed.done, unitTotal: parsed.total });
          }
        }
      } catch (e) {
        // Cancellation/timeout during a streamed response: recycle the worker for every endpoint.
        if (requestSignal.aborted || timedOut) throw transportFailure(e);
        // The stream broke mid-run; stop the native decode instead of letting it grind on.
        void this.stop();
        throw toSttError(e, 'engine/request-failed');
      }
      if (failure) throw failure;
      if (!done) {
        if (requestSignal.aborted || timedOut) throw transportFailure(new Error('engine request aborted'));
        throw new SttError('engine/request-failed', 'the engine closed the stream without a result', { details: { stderr: this.lastStderr.slice(-2000) } });
      }
      return /** @type {T} */ (done);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
      removeResAbort?.();
    }
  }
}
