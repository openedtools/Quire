// The audio file a recording writes (plan PI9, PI23): AAC, mono, 16 kHz, about 22 MB an hour, in
// ADTS framing (`.aac`), where every frame carries its own header, so a crash or a killed app
// leaves a file that plays up to the last second written. `.m4a` and `.caf` are unreadable until
// closed. Audio stays on the phone (it never enters the vault in version 1).

import AVFoundation

public enum RecordingAudio {
    public static let fileExtension = "aac"

    public static var settings: [String: Any] { [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48_000,
    ] }

    public static func makeFile(at url: URL) throws -> AVAudioFile {
        try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    }

    /// Writes `seconds` of silence, standing in for a continued meeting's earlier audio that was
    /// already deleted, so its lines' times and the audio stay in step.
    public static func writeSilence(_ seconds: Double, to file: AVAudioFile) throws {
        let format = file.processingFormat
        var left = AVAudioFrameCount(max(0, seconds) * format.sampleRate)
        while left > 0 {
            let count = min(left, 16_000)
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count) else { return }
            buffer.frameLength = count
            try file.write(from: buffer)
            left -= count
        }
    }

    /// Appends a continued part's audio to the meeting's. ADTS frames each carry their own header,
    /// so two files of the same settings join by appending one to the other.
    public static func append(_ part: URL, to main: URL) throws {
        let data = try Data(contentsOf: part)
        let handle = try FileHandle(forWritingTo: main)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: data)
        try FileManager.default.removeItem(at: part)
    }
}
