// Continue recording on the phone (the owner's request, 2026-12-01): a finished meeting resumes in
// the app's own folder, keeps everything but what the recording changes, its new lines run on from
// where it ended, it moves back over the vault's copy (removing the old transcript file), and the
// audio joins. All content is made up.

import AVFoundation
import Foundation
import Testing
@testable import RecordingKit
import VaultKit

private let device = "dev-0a1b2c3d"
private let t0 = Date(timeIntervalSince1970: 1_790_000_000)

private func tempDir(_ name: String) -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(name)-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func vault() throws -> URL {
    let root = tempDir("vault")
    let marker = Marker(format: "quire-vault", version: 1, minReader: 1, vaultID: newULID(at: t0), created: timestampString(t0), createdBy: "dev-desktop1")
    try Data(renderMarker(marker).utf8).write(to: root.appendingPathComponent("quire-format.json"))
    return root
}

/// A thoughts recording, finished, with a summary, a named speaker and notes added afterwards
private func finishedThoughts(in folder: URL) throws -> (Note, [Segment]) {
    var s = RecordingSession(folder: folder, title: "Pond thoughts", started: t0, deviceID: device, transcriptOnly: false, retention: .d7, kind: "thoughts")
    try s.add(text: "The benches come first.", start: 0.5, end: 3.0)
    try s.add(text: "Then the tap by the gate.", start: 40, end: 44)
    try s.finish(at: t0.addingTimeInterval(45), duration: 45)
    var note = try parseNote(Data(contentsOf: s.noteURL))
    note.summary = SummaryMeta(status: "done", generatedAt: timestampString(t0), model: "apple-on-device")
    note.speakers = [Speaker(slot: 1, name: "Me", person: nil)]
    note.body = "## Summary\nBenches, then the tap.\n\n## Notes\n\nAsk about paint.\n"
    note.extra.append(("desktop_key", .str("kept")))
    try Data(renderNote(note).utf8).write(to: s.noteURL, options: .atomic)
    return (note, s.segments)
}

@Test func aResumedMeetingKeepsEverythingAndRunsOn() throws {
    let local = tempDir("local")
    let (note, segments) = try finishedThoughts(in: local)
    var s = RecordingSession(resuming: note, segments: segments, folder: local, deviceID: device, now: t0.addingTimeInterval(3600))
    #expect(s.partOffset == 45)
    #expect(s.kind == "thoughts" && s.id == note.id)
    try s.add(text: "And the shed keys.", start: 0.4, end: 2.5)
    try s.bookmark(at: 1.0)
    try s.finish(at: t0.addingTimeInterval(3610), duration: 10)
    let saved = try parseNote(Data(contentsOf: s.noteURL))
    #expect(saved.title == "Pond thoughts" && saved.summary?.model == "apple-on-device", "summary kept until it is made again")
    #expect(saved.speakers == note.speakers)
    #expect(saved.body.hasPrefix("## Summary\nBenches, then the tap.\n\n## Notes\n\nAsk about paint.\n"), "notes kept")
    #expect(saved.body.contains("- Bookmark at 00:46"), "the bookmark's time runs on too")
    #expect(saved.extra.contains { $0.0 == "desktop_key" }, "unknown keys kept")
    #expect(saved.durationS == 55 && saved.rev > note.rev)
    #expect(saved.audio.expires != nil, "the deadline counts from the latest stop")
    let ref = try #require(saved.transcript)
    let (_, lines) = try parseSidecar(Data(contentsOf: local.appendingPathComponent(ref.file)))
    #expect(lines.map(\.text) == ["The benches come first.", "Then the tap by the gate.", "And the shed keys."])
    #expect(lines[2].start == 45.4 && lines[2].end == 47.5)
    let parts = RecordingSession.continuedParts(of: saved)
    #expect(parts.count == 1 && parts[0].offset == 45)
    // A second continuation adds a second part
    let again = RecordingSession(resuming: saved, segments: lines, folder: local, deviceID: device, now: t0.addingTimeInterval(7200))
    #expect(again.partOffset == 55)
}

@Test func theContinuedMeetingReplacesItsVaultCopyAndItsOldTranscript() throws {
    let local = tempDir("local")
    let root = try vault()
    let (note, segments) = try finishedThoughts(in: local)
    let first = try VaultWriter(root: root).moveIn(note: local.appendingPathComponent("\(note.id).md"), folderID: nil)
    let oldSidecar = try #require(note.transcript?.file)
    #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(oldSidecar).path))

    // Resumed from the vault's copy into the app's own folder, continued, moved back
    let inVault = try parseNote(Data(contentsOf: root.appendingPathComponent(first.path)))
    var s = RecordingSession(resuming: inVault, segments: segments, folder: local, deviceID: device, now: t0.addingTimeInterval(3600))
    try s.add(text: "And the shed keys.", start: 0.4, end: 2.5)
    try s.finish(at: t0.addingTimeInterval(3610), duration: 10)
    _ = try VaultWriter(root: root).moveIn(note: s.noteURL, folderID: nil)
    let contents = try VaultReader(root: root).read()
    let meeting = try #require(contents.meetings.first { $0.id == note.id })
    #expect(meeting.segments?.count == 3)
    #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(oldSidecar).path), "the old transcript file is gone")
}

@Test func audioJoinsAndSilenceStandsIn() throws {
    let dir = tempDir("audio")
    func write(_ name: String, seconds: Double, silence: Double = 0) throws -> URL {
        let url = dir.appendingPathComponent(name)
        let file = try RecordingAudio.makeFile(at: url)
        if silence > 0 { try RecordingAudio.writeSilence(silence, to: file) }
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(seconds * 16_000))!
        buffer.frameLength = buffer.frameCapacity
        for i in 0..<Int(buffer.frameLength) { buffer.floatChannelData![0][i] = sin(Float(i) * 0.1) * 0.2 }
        try file.write(from: buffer)
        return url
    }
    let main = try write("m.aac", seconds: 3)
    let part = try write("m.part.aac", seconds: 2)
    try RecordingAudio.append(part, to: main)
    #expect(!FileManager.default.fileExists(atPath: part.path))
    let joined = try AVAudioFile(forReading: main)
    let seconds = Double(joined.length) / joined.fileFormat.sampleRate
    // AAC adds about 0.15 s of padding per file; the part's lines start at the file's real length
    #expect(abs(seconds - 5) < 0.5, "joined is \(seconds) s")
    let withSilence = try AVAudioFile(forReading: try write("s.aac", seconds: 2, silence: 4))
    #expect(abs(Double(withSilence.length) / withSilence.fileFormat.sampleRate - 6) < 0.5)
    let resumed = RecordingSession(resuming: try parseNote(Data(renderNote(Note(id: newULID(at: t0), title: "x", created: timestampString(t0), updated: timestampString(t0), updatedBy: device, rev: 1, started: timestampString(t0), ended: timestampString(t0), durationS: 3, language: nil, source: "recorded", mode: "audio", speakers: [], transcript: nil, summary: nil, audio: AudioMeta(retention: "keep", expires: nil, state: "present", deletedAt: nil), extra: [], body: "")).utf8)), segments: [], folder: dir, deviceID: device, now: t0, audioSeconds: seconds)
    #expect(resumed.partOffset == (seconds * 100).rounded() / 100, "the part starts at the audio's real end")
}
