import { io } from 'socket.io-client';

const isDev = import.meta.env.DEV;
const SOCKET_URL =
  import.meta.env.VITE_SOCKET_URL ||
  (isDev ? `http://${window.location.hostname}:3001` : window.location.origin);

// Use polling -> websocket upgrade (official default) so mobile networks/VPNs connect immediately
const socket = io(SOCKET_URL, {
  autoConnect: false,
  transports: ['polling', 'websocket'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
});

export default socket;
