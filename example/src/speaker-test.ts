// Speaker check, independent of any call: a tone sent to an <audio> element through a MediaStream, the way the SDK plays the
// remote voice. It goes to the speaker chosen under Audio where the browser can route it.
import { els } from './dom';
import { log } from './log';
import { errorMessage } from './messages';

export function initSpeakerTest(): void {
  els.beep.onclick = async () => {
    els.beep.disabled = true;
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const dest = ctx.createMediaStreamDestination();
      gain.gain.value = 0.2;
      osc.frequency.value = 440;
      osc.connect(gain).connect(dest);
      const audio = new Audio();
      audio.srcObject = dest.stream;
      if (typeof audio.setSinkId === 'function' && els.speaker.value) await audio.setSinkId(els.speaker.value);
      await audio.play();
      osc.start();
      log('info', 'Test tone playing (440 Hz, 1 s). If you hear nothing, the tab, the site or the output device is muted.');
      setTimeout(() => {
        osc.stop();
        audio.pause();
        audio.srcObject = null;
        void ctx.close();
        els.beep.disabled = false;
      }, 1000);
    } catch (e) {
      log('error', `Test tone failed: ${errorMessage(e)}`);
      els.beep.disabled = false;
    }
  };
}
