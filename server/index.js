const express = require('express');
const http = require('http');
const path = require('path');
const { Readable } = require('stream');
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

function isBlockedHost(hostname) {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host.startsWith('169.254.') ||
    host.endsWith('.local')
  ) {
    return true;
  }
  return false;
}

// Optional video stream proxy (supports Range requests for Kinogo / MP4 / HLS)
app.get('/api/proxy', async (req, res) => {
  const rawUrl = req.query.url;
  if (!rawUrl || typeof rawUrl !== 'string') {
    return res.status(400).json({ error: 'Missing url parameter' });
  }

  let targetUrl;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  if (!['http:', 'https:'].includes(targetUrl.protocol) || isBlockedHost(targetUrl.hostname)) {
    return res.status(403).json({ error: 'URL not allowed' });
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const upstreamHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: '*/*',
    };

    if (req.headers.range) {
      upstreamHeaders.Range = req.headers.range;
    }

    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).json({
        error: `Upstream server returned ${upstream.status}`,
      });
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isPlaylist =
      contentType.includes('mpegurl') ||
      targetUrl.pathname.toLowerCase().endsWith('.m3u8');

    // Rewrite relative URLs inside HLS playlists so segments also go through the proxy
    if (isPlaylist) {
      const playlistText = await upstream.text();
      const baseUrl = upstream.url || targetUrl.toString();
      const rewritten = playlistText
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/g, (_, uri) => {
              const abs = new URL(uri, baseUrl).toString();
              return `URI="/api/proxy?url=${encodeURIComponent(abs)}"`;
            });
          }
          const abs = new URL(trimmed, baseUrl).toString();
          return `/api/proxy?url=${encodeURIComponent(abs)}`;
        })
        .join('\n');

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(200).send(rewritten);
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (!res.headersSent) {
      res.status(502).json({ error: 'Failed to proxy video stream' });
    }
  }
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
