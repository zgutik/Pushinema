const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

// Smooth movie-friendly bitrates that avoid freezing over VPN / mobile links
const BITRATE_BY_MODE = {
  screen: 3_000_000, // 3 Mbps @ 720p-1080p30
  file: 5_000_000,   // 5 Mbps @ 30fps
};

function tuneSenderEncoding(pc, mode = 'screen') {
  try {
    const videoSender = pc
      .getSenders()
      .find((sender) => sender.track && sender.track.kind === 'video');
    if (!videoSender || typeof videoSender.getParameters !== 'function') return;

    const params = videoSender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = BITRATE_BY_MODE[mode] || BITRATE_BY_MODE.screen;
    params.encodings[0].maxFramerate = 30;
    // Prefer smooth motion over frozen frames when bandwidth fluctuates
    params.degradationPreference = 'maintain-framerate';
    videoSender.setParameters(params).catch(() => {});
  } catch {
    // Ignore unsupported bitrate tuning on older browsers
  }
}

/**
 * Safely captures a MediaStream from an HTMLVideoElement across Chromium & Firefox.
 */
export function captureVideoElementStream(videoEl) {
  if (!videoEl) return null;
  let stream = null;
  if (typeof videoEl.captureStream === 'function') {
    stream = videoEl.captureStream();
  } else if (typeof videoEl.mozCaptureStream === 'function') {
    stream = videoEl.mozCaptureStream();
  }
  if (stream) {
    stream.getVideoTracks().forEach((track) => {
      try {
        track.contentHint = 'motion';
      } catch {
        // ignore
      }
    });
  }
  return stream;
}

/**
 * Creates a Host-side RTCPeerConnection for one viewer and initiates an SDP offer.
 */
export async function createHostPeer({
  viewerSocketId,
  stream,
  mode = 'screen',
  roomId,
  socket,
  onStateChange,
}) {
  const pc = new RTCPeerConnection(ICE_CONFIG);
  const pendingIce = [];

  stream.getTracks().forEach((track) => {
    if (track.kind === 'video') {
      try {
        track.contentHint = 'motion';
      } catch {
        // ignore
      }
    }
    pc.addTrack(track, stream);
  });

  tuneSenderEncoding(pc, mode);

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('p2p-ice-candidate', {
        roomId,
        targetSocketId: viewerSocketId,
        candidate: event.candidate,
      });
    }
  };

  pc.onconnectionstatechange = () => {
    onStateChange?.(viewerSocketId, pc.connectionState);
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  socket.emit('p2p-offer', {
    roomId,
    targetSocketId: viewerSocketId,
    sdp: pc.localDescription,
  });

  return {
    pc,
    async handleAnswer(sdp) {
      if (pc.signalingState === 'closed') return;
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      while (pendingIce.length > 0) {
        const candidate = pendingIce.shift();
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
    },
    async addIceCandidate(candidate) {
      if (pc.signalingState === 'closed') return;
      if (pc.remoteDescription && pc.remoteDescription.type) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      } else {
        pendingIce.push(candidate);
      }
    },
    close() {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Creates a Viewer-side RTCPeerConnection, accepts host SDP offer, and returns remote MediaStream.
 */
export async function createViewerPeer({
  hostSocketId,
  offerSdp,
  roomId,
  socket,
  onStream,
  onStateChange,
}) {
  const pc = new RTCPeerConnection(ICE_CONFIG);
  const pendingIce = [];
  const fallbackStream = new MediaStream();

  pc.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      onStream?.(event.streams[0]);
      return;
    }
    fallbackStream.addTrack(event.track);
    onStream?.(fallbackStream);
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('p2p-ice-candidate', {
        roomId,
        targetSocketId: hostSocketId,
        candidate: event.candidate,
      });
    }
  };

  pc.onconnectionstatechange = () => {
    onStateChange?.(pc.connectionState);
  };

  await pc.setRemoteDescription(new RTCSessionDescription(offerSdp));

  while (pendingIce.length > 0) {
    const candidate = pendingIce.shift();
    await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
  }

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  socket.emit('p2p-answer', {
    roomId,
    targetSocketId: hostSocketId,
    sdp: pc.localDescription,
  });

  return {
    pc,
    async addIceCandidate(candidate) {
      if (pc.signalingState === 'closed') return;
      if (pc.remoteDescription && pc.remoteDescription.type) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      } else {
        pendingIce.push(candidate);
      }
    },
    close() {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
    },
  };
}
