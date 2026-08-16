import { io } from 'socket.io-client';

const isDev = import.meta.env.DEV;
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL 
  || (isDev ? `http://${window.location.hostname}:3001` : window.location.origin);

const socket = io(SOCKET_URL, {
  autoConnect: false,
  transports: ['websocket', 'polling'],
});

export default socket;
