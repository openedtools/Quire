// Paragraphs (the owner's request, 2026-12-01). The pause detector ends a piece at every short
// pause, so one sentence can arrive as several lines, each with its own time. For reading and
// copying, consecutive lines of one speaker with short pauses between them are shown as one
// paragraph under the first line's time. Nothing underneath changes: every line keeps its own
// time, text and speaker. The desktop follows the same rules (`docs/vault-fixtures/paragraphs.json`).

import Foundation
import VaultKit

public enum ParagraphRules {
    /// A pause longer than this starts a new paragraph
    public static let maxGapSeconds = 2.5
    /// A paragraph never spans more than this
    public static let maxSeconds = 60.0
    public static let maxCharacters = 700
}

/// Positions of the segments in each paragraph. `breaks` are where continued parts start (seconds):
/// a paragraph never crosses one. `isolating` marks a segment that stands alone.
public func paragraphs(of segments: [Segment], breaks: [Double] = [], isolating: (Segment) -> Bool = { _ in false }) -> [[Int]] {
    var groups: [[Int]] = []
    var start = 0.0
    var characters = 0
    for (i, segment) in segments.enumerated() {
        let length = segment.text.trimmingCharacters(in: .whitespacesAndNewlines).count
        if i > 0, var current = groups.last {
            let previous = segments[i - 1]
            let first = segments[current[0]]
            let joins = !isolating(segment) && !isolating(previous)
                && segment.speaker == first.speaker
                && segment.start - previous.end <= ParagraphRules.maxGapSeconds
                && segment.end - start <= ParagraphRules.maxSeconds
                && characters + 1 + length <= ParagraphRules.maxCharacters
                && !breaks.contains { previous.start < $0 - 0.001 && segment.start >= $0 - 0.001 }
            if joins {
                current.append(i)
                groups[groups.count - 1] = current
                characters += 1 + length
                continue
            }
        }
        groups.append([i])
        start = segment.start
        characters = length
    }
    return groups
}

/// A paragraph's words: its lines joined by one space, blank lines adding nothing.
public func joinedText(_ lines: [Segment]) -> String {
    lines.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " ")
}
