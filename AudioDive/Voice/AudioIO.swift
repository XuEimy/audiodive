import AVFoundation
import Accelerate

/// Microphone in (16 kHz mono PCM16, 20 ms frames) and speech out (24 kHz PCM16),
/// with macOS's own echo cancellation so the model doesn't hear itself.
final class AudioIO: @unchecked Sendable {
    /// Called on the audio thread with one 20 ms frame (640 bytes).
    var onFrame: ((Data) -> Void)?

    private var engine = AVAudioEngine()
    private var player = AVAudioPlayerNode()
    private let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!
    private let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    private var converter: AVAudioConverter?
    private var pending = Data()
    private let lock = NSLock()
    private var _muted = false
    private var _inLevel: Float = 0
    private var _outLevel: Float = 0
    private var queuedFrames: AVAudioFramePosition = 0
    private var injected = Data()
    private(set) var running = false

    var muted: Bool {
        get { lock.withLock { _muted } }
        set { lock.withLock { _muted = newValue } }
    }
    var inputLevel: Float { lock.withLock { _inLevel } }
    var outputLevel: Float { lock.withLock { _outLevel } }
    /// Seconds of speech waiting to be played.
    var queuedSeconds: Double { Double(lock.withLock { queuedFrames }) / 24_000 }

    /// Whether echo cancellation is on (it can fail on some Bluetooth headsets).
    private(set) var echoCancelling = false

    func start() throws {
        guard !running else { return }
        do {
            try start(voiceProcessing: true)
        } catch {
            NSLog("audiodive: voice processing failed (%@), starting without echo cancellation", "\(error)")
            teardown()
            try start(voiceProcessing: false)
        }
    }

    private func teardown() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        engine = AVAudioEngine()
        player = AVAudioPlayerNode()
    }

    private func start(voiceProcessing: Bool) throws {
        // The output side must exist before voice processing is switched on,
        // or the I/O unit fails to initialize (-10875) on some devices.
        _ = engine.outputNode
        _ = engine.mainMixerNode
        let input = engine.inputNode
        if voiceProcessing {
            try input.setVoiceProcessingEnabled(true)
            if #available(macOS 14.0, *) {
                input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
            }
        }
        echoCancelling = voiceProcessing
        let inFormat = input.outputFormat(forBus: 0)
        guard inFormat.sampleRate > 0, let conv = AVAudioConverter(from: inFormat, to: micFormat) else {
            throw AgentError.message("没有可用的麦克风")
        }
        conv.downmix = true
        converter = conv

        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: outFormat)

        input.installTap(onBus: 0, bufferSize: 960, format: inFormat) { [weak self] buf, _ in
            self?.captured(buf)
        }
        engine.prepare()
        try engine.start()
        player.play()
        running = true
    }

    func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        player.stop()
        engine.stop()
        if echoCancelling { try? engine.inputNode.setVoiceProcessingEnabled(false) }
        engine.detach(player)
        engine = AVAudioEngine()
        player = AVAudioPlayerNode()
        running = false
        lock.withLock { queuedFrames = 0; _inLevel = 0; _outLevel = 0; pending.removeAll() }
    }

    private func captured(_ buf: AVAudioPCMBuffer) {
        guard let converter else { return }
        let ratio = micFormat.sampleRate / buf.format.sampleRate
        let cap = AVAudioFrameCount(Double(buf.frameLength) * ratio + 32)
        guard let out = AVAudioPCMBuffer(pcmFormat: micFormat, frameCapacity: cap) else { return }
        var fed = false
        var err: NSError?
        converter.convert(to: out, error: &err) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true
            status.pointee = .haveData
            return buf
        }
        guard err == nil, out.frameLength > 0, let ch = out.int16ChannelData else { return }
        let n = Int(out.frameLength)
        var level: Float = 0
        var data = Data(bytes: ch[0], count: n * 2)
        // RMS for the orb.
        var f = [Float](repeating: 0, count: n)
        vDSP_vflt16(ch[0], 1, &f, 1, vDSP_Length(n))
        vDSP_rmsqv(f, 1, &level, vDSP_Length(n))
        level /= 32768
        let mute = lock.withLock { () -> Bool in
            _inLevel = _inLevel * 0.6 + min(1, level * 6) * 0.4
            return _muted
        }
        // Duplex mode wants a steady stream: send silence while muted.
        if mute { data = Data(count: data.count) }
        var frames: [Data] = []
        lock.withLock {
            // Test audio replaces the microphone at the same real-time pace.
            if !injected.isEmpty {
                let take = min(data.count, injected.count)
                var d = injected.prefix(take)
                injected.removeFirst(take)
                if d.count < data.count { d.append(Data(count: data.count - d.count)) }
                data = Data(d)
            }
            pending.append(data)
            while pending.count >= 640 {
                frames.append(pending.prefix(640))
                pending.removeFirst(640)
            }
        }
        for fr in frames { onFrame?(fr) }
    }

    /// Queue 24 kHz PCM16 speech from the model.
    func play(_ pcm: Data) {
        guard running else { return }
        let n = pcm.count / 2
        guard n > 0, let buf = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: AVAudioFrameCount(n)) else { return }
        buf.frameLength = AVAudioFrameCount(n)
        let dst = buf.floatChannelData![0]
        pcm.withUnsafeBytes { raw in
            let src = raw.bindMemory(to: Int16.self)
            vDSP_vflt16(src.baseAddress!, 1, dst, 1, vDSP_Length(n))
        }
        var scale: Float = 1.0 / 32768
        vDSP_vsmul(dst, 1, &scale, dst, 1, vDSP_Length(n))
        var level: Float = 0
        vDSP_rmsqv(dst, 1, &level, vDSP_Length(n))

        // The stream is paced in real time; if we fell behind, drop instead of drifting.
        if queuedSeconds > 1.2 { return }
        lock.withLock { queuedFrames += AVAudioFramePosition(n) }
        player.scheduleBuffer(buf) { [weak self] in
            guard let self else { return }
            self.lock.withLock {
                self.queuedFrames = max(0, self.queuedFrames - AVAudioFramePosition(n))
                if self.queuedFrames == 0 { self._outLevel = 0 }
            }
        }
        lock.withLock { _outLevel = _outLevel * 0.5 + min(1, level * 5) * 0.5 }
    }

    /// Feed 16 kHz PCM16 mono audio in place of the microphone (for tests).
    func inject(_ pcm: Data) {
        lock.withLock { injected.append(pcm) }
    }

    /// Drop whatever is queued (user interrupted).
    func flush() {
        guard running else { return }
        player.stop()
        player.play()
        lock.withLock { queuedFrames = 0; _outLevel = 0 }
    }
}
