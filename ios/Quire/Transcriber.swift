// Parakeet v3 on the Neural Engine through FluidAudio, loaded from the checked local files only
// (no download of its own). One piece of audio at a time (plan PI7).

import AVFoundation
import FluidAudio
import Foundation
import os
import RecordingKit

/// Timings and failure kinds of the speech model, for finding out why a start was slow. Numbers
/// and error kinds only: never meeting text, names or keys.
let transcriptionLog = Logger(subsystem: "Quire", category: "transcription")

/// An error as a short, harmless label (its domain and code), safe to show and to log.
func failureKind(_ error: Error) -> String {
    let e = error as NSError
    return "\(e.domain) \(e.code)"
}

actor Transcriber {
    private var manager: AsrManager?
    private var warm = false
    private var preparing: Task<Void, Error>?

    func load(from directory: URL) throws {
        guard manager == nil else { return }
        let models = try AsrModels.loadLocal(from: directory, version: .v3)
        manager = AsrManager(config: .default, models: models)
    }

    /// True once the model is loaded and has run once, so the next piece is not the one that pays
    /// for preparing it on the Neural Engine (the first run after an app update is slow).
    var isReady: Bool { warm }

    /// Loads the model (one retry) and puts one second of silence through it. Safe to call from
    /// several places at once: the work runs once and everyone waits for it; after a failure the
    /// next call tries again. Logs timings only, never text.
    func prepare(from directory: URL) async throws {
        if warm { return }
        if let task = preparing { return try await task.value }
        let task = Task { try await self.prepareOnce(from: directory) }
        preparing = task
        defer { preparing = nil }
        try await task.value
    }

    private func prepareOnce(from directory: URL) async throws {
        let started = Date()
        do {
            try load(from: directory)
        } catch {
            transcriptionLog.error("model load failed once (\(failureKind(error), privacy: .public)); trying again")
            try load(from: directory)
        }
        let loaded = Date().timeIntervalSince(started)
        do {
            _ = try await transcribe([Float](repeating: 0, count: PauseSegmenter.sampleRate))
            let warmUp = Date().timeIntervalSince(started) - loaded
            transcriptionLog.info("model ready: load \(loaded, format: .fixed(precision: 1)) s, warm-up \(warmUp, format: .fixed(precision: 1)) s")
        } catch {
            // The model is loaded; a warm-up that fails still leaves the normal retry for real pieces
            transcriptionLog.error("warm-up failed (\(failureKind(error), privacy: .public)) after load \(loaded, format: .fixed(precision: 1)) s")
        }
        warm = true
    }

    /// The text of one piece. Very short pieces are padded with silence to a full second.
    func transcribe(_ samples: [Float]) async throws -> String {
        guard let manager else { return "" }
        var audio = samples
        if audio.count < PauseSegmenter.sampleRate {
            audio += [Float](repeating: 0, count: PauseSegmenter.sampleRate - audio.count)
        }
        var state = TdtDecoderState.make()
        return try await manager.transcribe(audio, decoderState: &state).text
    }
}

/// Reads any audio file iOS can decode as 16 kHz mono samples (for import, F-IOS-REC-4).
func readSamples(from url: URL) throws -> [Float] {
    let file = try AVAudioFile(forReading: url)
    let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(PauseSegmenter.sampleRate), channels: 1, interleaved: false)!
    guard let converter = AVAudioConverter(from: file.processingFormat, to: target) else { throw URLError(.cannotDecodeContentData) }
    var out: [Float] = []
    let inputCapacity: AVAudioFrameCount = 16_384
    var finished = false
    while !finished {
        let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: 16_384)!
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, inputStatus in
            let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: inputCapacity)!
            do {
                try file.read(into: input, frameCount: inputCapacity)
            } catch {
                inputStatus.pointee = .endOfStream
                return nil
            }
            if input.frameLength == 0 {
                inputStatus.pointee = .endOfStream
                return nil
            }
            inputStatus.pointee = .haveData
            return input
        }
        if let error { throw error }
        if let data = output.floatChannelData, output.frameLength > 0 {
            out += Array(UnsafeBufferPointer(start: data[0], count: Int(output.frameLength)))
        }
        finished = status == .endOfStream || status == .error || output.frameLength == 0
    }
    return out
}
