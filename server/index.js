const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const cors = require('cors');
const { setupSocketHandlers } = require('./sockets/roomHandler');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || '*',
    methods: ['GET', 'POST'],
  },
  pingTimeout: 60000,
  pingInterval: 25000,
});

app.use(cors({ origin: process.env.CLIENT_URL || '*' }));
app.use(express.json());

// In-memory rooms storage
const rooms = new Map();

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size });
});

// Socket.io setup
setupSocketHandlers(io, rooms);

// API routes for parsing external video URLs (placeholder — puppeteer removed)
app.post('/api/parse', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  return res.status(400).json({ 
    error: 'Автопарсинг временно недоступен. Используйте прямые ссылки на видео (.mp4 или .m3u8). Нажмите «?» в интерфейсе, чтобы узнать как получить ссылку.' 
  });
});

// Serve static client build in production
const clientDistPath = path.join(__dirname, '..', 'client', 'dist');
app.use(express.static(clientDistPath));

// SPA fallback — all non-API routes serve index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(clientDistPath, 'index.html'));
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Pushinema] Server running on http://localhost:${PORT}`);
});
