const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

// Target up to 10 Mbps video bitrate (WebRTC adapts downward automatically if viewer's link is slower)
const MAX_VIDEO_BITRATE = 10_000_000;

function tuneSenderBitrate(pc) {
  try {
    const videoSender = pc
      .getSenders()
      .find((sender) => sender.track && sender.track.kind === 'video');
    if (!videoSender || typeof videoSender.getParameters !== 'function') return;

    const params = videoSender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = MAX_VIDEO_BITRATE;
    params.degradationPreference = 'maintain-resolution';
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
  if (typeof videoEl.captureStream === 'function') {
    return videoEl.captureStream();
  }
  if (typeof videoEl.mozCaptureStream === 'function') {
    return videoEl.mozCaptureStream();
  }
  return null;
}

/**
 * Creates a Host-side RTCPeerConnection for one viewer and initiates an SDP offer.
 */
export async function createHostPeer({
  viewerSocketId,
  stream,
  roomId,
  socket,
  onStateChange,
}) {
  const pc = new RTCPeerConnection(ICE_CONFIG);
  const pendingIce = [];

  stream.getTracks().forEach((track) => {
    pc.addTrack(track, stream);
  });

  tuneSenderBitrate(pc);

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
