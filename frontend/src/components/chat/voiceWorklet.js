// The WebView's AudioContext runs at 16 kHz. No output is written, so
// connecting the node to the destination keeps it alive without an echo.
class VoiceInput extends AudioWorkletProcessor {
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (mono) this.port.postMessage(mono);
    return true;
  }
}
registerProcessor('spark-voice-input', VoiceInput);
