import { io } from 'socket.io-client';
const TOKEN = process.env.WS_TOKEN;
const API = 'http://localhost:4000';
const sock = io(API + '/screens', { auth: { token: TOKEN }, transports: ['websocket'], reconnection: false });
sock.on('connect', () => {
  console.log('CONN id=' + sock.id);
  // Emit without ack
  sock.emit('heartbeat', { status: 'online' });
  console.log('SENT heartbeat (no ack)');
  // Also try with ack
  sock.emit('heartbeat', { status: 'online' }, (r) => console.log('ACK=', JSON.stringify(r)));
  console.log('SENT heartbeat (with ack cb)');
  setTimeout(() => { console.log('TIMEOUT — no ack received'); sock.close(); process.exit(0); }, 5000);
});
sock.on('connect_error', (e) => { console.log('CONN_ERR', e?.message); process.exit(1); });
sock.onAny((event, ...args) => console.log('INCOMING event=' + event + ' args=' + JSON.stringify(args)));
