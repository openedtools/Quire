// Paragraphs (the owner's request, 2026-12-01): the shared cases in docs/vault-fixtures/paragraphs.json,
// the same file the desktop's tests run, so both apps group lines the same way. Every text is made up.

import Foundation
import Testing
@testable import RecordingKit
import VaultKit

private struct Case {
    let name: String
    let breaks: [Double]
    let segments: [Segment]
    let groups: [[Int]]
}

private func load() throws -> (rules: [String: Double], cases: [Case]) {
    let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("docs/vault-fixtures/paragraphs.json")
    let root = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    let rules = try #require(root["rules"] as? [String: Double])
    let cases = try #require(root["cases"] as? [[String: Any]]).map { c -> Case in
        let lines = (c["lines"] as? [[String: Any]] ?? []).enumerated().map { i, l -> Segment in
            // "S1" is speaker 1, null is no speaker
            let speaker = (l["speaker"] as? String).flatMap { Int64($0.dropFirst()) }
            return Segment(id: "seg-\(i + 1)", start: (l["start"] as? NSNumber)?.doubleValue ?? 0, end: (l["end"] as? NSNumber)?.doubleValue ?? 0, speaker: speaker, text: l["text"] as? String ?? "")
        }
        return Case(name: c["name"] as? String ?? "", breaks: (c["parts"] as? [Double]) ?? [], segments: lines, groups: c["groups"] as? [[Int]] ?? [])
    }
    return (rules, cases)
}

@Test func theRulesMatchTheSharedFile() throws {
    let (rules, _) = try load()
    #expect(rules["maxGapSeconds"] == ParagraphRules.maxGapSeconds)
    #expect(rules["maxSeconds"] == ParagraphRules.maxSeconds)
    #expect(rules["maxCharacters"] == Double(ParagraphRules.maxCharacters))
}

@Test func everySharedCaseGroupsTheSameWayAsTheDesktop() throws {
    let (_, cases) = try load()
    #expect(cases.count >= 10)
    for c in cases {
        #expect(paragraphs(of: c.segments, breaks: c.breaks) == c.groups, "\(c.name)")
    }
}

@Test func aLineBeingTypedLiveStandsAlone() {
    let lines = [
        Segment(id: "a", start: 0, end: 3, speaker: 1, text: "We agreed"),
        Segment(id: "b", start: 3.2, end: 6, speaker: 1, text: "to buy benches."),
        Segment(id: "c", start: 6.2, end: 8, speaker: 1, text: "Done."),
    ]
    #expect(paragraphs(of: lines, isolating: { $0.id == "b" }) == [[0], [1], [2]])
    #expect(paragraphs(of: lines) == [[0, 1, 2]])
}

@Test func aParagraphReadsAsOneSentenceFlow() {
    let lines = [
        Segment(id: "a", start: 0, end: 3, speaker: 1, text: "We agreed"),
        Segment(id: "b", start: 3.2, end: 6, speaker: 1, text: "  to buy benches.  "),
        Segment(id: "c", start: 6.2, end: 8, speaker: 1, text: "   "),
    ]
    #expect(joinedText(lines) == "We agreed to buy benches.")
}
