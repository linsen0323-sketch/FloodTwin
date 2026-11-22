/**
 * 纯 Web Audio API 程序化防汛沙盘声学合成器（零外部音频文件依赖）
 * 包含：随降雨强度动态滤波的立体雨幕声、雷暴低频轰鸣、水泵运转低鸣与精密操作微音效
 */
class FloodSoundscapeEngine {
  private ctx: AudioContext | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private pumpGain: GainNode | null = null;
  private enabled = false;

  get isEnabled(): boolean {
    return this.enabled;
  }

  toggle(nextState?: boolean): boolean {
    const target = nextState ?? !this.enabled;
    this.enabled = target;
    if (target) {
      this.ensureContext();
      if (this.ctx?.state === "suspended") {
        void this.ctx.resume();
      }
      this.playChime("activate");
    } else if (this.rainGain && this.ctx) {
      this.rainGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      if (this.pumpGain) this.pumpGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
    }
    return this.enabled;
  }

  private ensureContext(): void {
    if (this.ctx || typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      // 2 秒循环粉红/棕噪雨幕缓冲
      const length = ctx.sampleRate * 2;
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < length; i += 1) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.96300 * b1 + white * 0.2965164;
        b2 = 0.57000 * b2 + white * 1.0526913;
        data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.08;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 950;
      filter.Q.value = 0.65;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      source.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      source.start();

      // 移动泵站涡轮低频嗡鸣
      const pumpOsc = ctx.createOscillator();
      pumpOsc.type = "triangle";
      pumpOsc.frequency.value = 68;
      const pumpFilter = ctx.createBiquadFilter();
      pumpFilter.type = "lowpass";
      pumpFilter.frequency.value = 160;
      const pumpGain = ctx.createGain();
      pumpGain.gain.value = 0;
      pumpOsc.connect(pumpFilter);
      pumpFilter.connect(pumpGain);
      pumpGain.connect(ctx.destination);
      pumpOsc.start();

      this.rainFilter = filter;
      this.rainGain = gain;
      this.pumpGain = pumpGain;
    } catch {
      this.ctx = null;
    }
  }

  updateAmbience(rainIntensityMmH: number, pumpCount: number, running: boolean): void {
    if (!this.enabled || !this.ctx || !this.rainGain || !this.rainFilter) return;
    const now = this.ctx.currentTime;
    if (!running) {
      this.rainGain.gain.setTargetAtTime(0, now, 0.15);
      this.pumpGain?.gain.setTargetAtTime(0, now, 0.15);
      return;
    }
    const normalizedRain = Math.max(0, Math.min(1, rainIntensityMmH / 150));
    this.rainGain.gain.setTargetAtTime(normalizedRain * 0.16, now, 0.22);
    this.rainFilter.frequency.setTargetAtTime(680 + normalizedRain * 1450, now, 0.25);
    if (this.pumpGain) {
      const pumpLevel = Math.min(0.045, pumpCount * 0.014);
      this.pumpGain.gain.setTargetAtTime(pumpLevel, now, 0.2);
    }
  }

  triggerThunder(): void {
    if (!this.enabled || !this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const duration = 1.6;
      const buffer = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * duration), this.ctx.sampleRate);
      const out = buffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < out.length; i += 1) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.04 * white) / 1.04;
        const env = Math.exp(-i / (this.ctx.sampleRate * 0.55)) * (0.65 + 0.35 * Math.sin(i * 0.0008));
        out[i] = last * 2.6 * env;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(195, now);
      lp.frequency.exponentialRampToValueAtTime(52, now + duration);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      src.connect(lp);
      lp.connect(gain);
      gain.connect(this.ctx.destination);
      src.start(now);
    } catch {
      // ignore audio gesture blocks
    }
  }

  playChime(kind: "activate" | "deploy" | "alert" | "complete"): void {
    if (!this.enabled || !this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = kind === "alert" ? "sine" : "triangle";
      if (kind === "deploy") {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(780, now + 0.09);
      } else if (kind === "alert") {
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.setValueAtTime(660, now + 0.11);
      } else if (kind === "complete") {
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.setValueAtTime(880, now + 0.1);
      } else {
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.exponentialRampToValueAtTime(660, now + 0.08);
      }
      gain.gain.setValueAtTime(0.065, now);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);
    } catch {
      // ignore
    }
  }
}

export const soundscape = new FloodSoundscapeEngine();
