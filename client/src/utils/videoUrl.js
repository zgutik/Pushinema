const YT_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Parses YouTube timestamp formats like "90", "90s", "2m30s", "1h2m3s".
 */
export function parseTimeParam(raw) {
  if (!raw) return 0;
  const trimmed = String(raw).trim().toLowerCase();
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 10);
  }
  const match = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!match) return 0;
  const hours = parseInt(match[1] || '0', 10);
  const minutes = parseInt(match[2] || '0', 10);
  const seconds = parseInt(match[3] || '0', 10);
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Extracts YouTube videoId and optional startTime from any YouTube URL format.
 */
export function extractYouTubeInfo(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  let videoId = null;

  if (host === 'youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0] || null;
  } else if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    if (parsed.pathname === '/watch') {
      videoId = parsed.searchParams.get('v');
    } else {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(parts[0])) {
        videoId = parts[1];
      }
    }
  }

  if (!videoId || !YT_ID_REGEX.test(videoId)) return null;

  const rawTime =
    parsed.searchParams.get('t') ||
    parsed.searchParams.get('start') ||
    (parsed.hash && parsed.hash.startsWith('#t=') ? parsed.hash.slice(3) : null);

  return {
    videoId,
    startTime: parseTimeParam(rawTime),
  };
}

/**
 * Classifies a pasted URL into youtube / hls / mp4 direct stream.
 */
export function parseVideoInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return { error: 'Введите ссылку на видео' };

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return { error: 'Некорректная ссылка' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { error: 'Поддерживаются только http:// и https:// ссылки' };
  }

  const yt = extractYouTubeInfo(normalized);
  if (yt) {
    return {
      url: `https://www.youtube.com/watch?v=${yt.videoId}`,
      type: 'youtube',
      videoId: yt.videoId,
      startTime: yt.startTime,
    };
  }

  const lower = normalized.toLowerCase();
  if (lower.includes('.m3u8')) {
    return {
      url: normalized,
      type: 'hls',
      startTime: 0,
    };
  }

  return {
    url: normalized,
    type: 'mp4',
    startTime: 0,
  };
}

/**
 * Builds the playback URL, optionally routing through the local Express stream proxy.
 */
export function buildPlaybackSrc(url, useProxy) {
  if (!url) return '';
  if (!useProxy) return url;
  return `/api/proxy?url=${encodeURIComponent(url)}`;
}
