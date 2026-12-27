import { createServer } from 'node:http';
// Test fixture: a ready engine worker that accepts HTTP requests and never replies.
const server = createServer(() => { /* intentionally never respond */ });
server.listen(0, '127.0.0.1', () => { console.log(JSON.stringify({ port: server.address().port })); });
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 60000);
