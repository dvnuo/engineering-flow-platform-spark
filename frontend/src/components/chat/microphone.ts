import processorURL from './voiceWorklet.js?url';

export function canCapture() {
  return typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof window.AudioContext === 'function';
}

/** Called from the Start click, so WebKit can allocate audio within the gesture. */
export async function microphone(signal: AbortSignal, samples: (data: Float32Array) => void, lost: () => void) {
  if (!canCapture()) throw new Error('voiceUnsupported');
  const context = new AudioContext({ sampleRate: 16000 });
  let stream: MediaStream | undefined;
  let processor: AudioWorkletNode | ScriptProcessorNode | undefined;
  let watchdog: number | undefined;
  let released = false;
  const releaseTracks = () => stream?.getTracks().forEach((track) => track.stop());
  const release = () => {
    released = true;
    window.clearInterval(watchdog);
    releaseTracks();
    context.onstatechange = null;
    if (processor) {
      processor.disconnect();
      if ('port' in processor) processor.port.close();
      else processor.onaudioprocess = null;
    }
    void context.close().catch(() => {});
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    if (context.sampleRate !== 16000) throw new Error('voiceUnsupported');
    const resumed = context.resume();
    const permission = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    }).then((media) => {
      stream = media;
      // Permission may arrive after the user stopped or closed the conversation.
      if (released) releaseTracks();
    });
    await Promise.all([permission, resumed]);
    if (signal.aborted || !stream) return;
    const track = stream.getAudioTracks()[0];
    if (track?.readyState !== 'live') throw new Error('voiceLost');
    track.addEventListener('ended', lost, { once: true, signal });
    const source = context.createMediaStreamSource(stream);
    // Silence still yields frames. A WebView that stops delivering any
    // audio should not leave a misleading listening indicator on screen.
    let frames = 0;
    const receive = (block: Float32Array) => {
      if (!block.length || released) return;
      frames++;
      samples(block);
    };
    const worklet = await context.audioWorklet?.addModule(processorURL).then(() => true, () => false);
    if (signal.aborted) return;
    if (worklet) {
      const node = new AudioWorkletNode(context, 'spark-voice-input', { channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = (event) => receive(event.data);
      node.onprocessorerror = lost;
      processor = node;
    } else {
      // Some embedded WebKit builds cannot load a worklet at the app's URL.
      const node = context.createScriptProcessor(1024, 1, 1);
      node.onaudioprocess = (event) => receive(event.inputBuffer.getChannelData(0));
      processor = node;
    }
    context.onstatechange = () => { if (context.state !== 'running') lost(); };
    source.connect(processor).connect(context.destination);
    watchdog = window.setInterval(() => {
      if (!frames) lost();
      frames = 0;
    }, 5000);
  } catch (error) {
    signal.removeEventListener('abort', release);
    if (!signal.aborted) release();
    throw error;
  }
}
