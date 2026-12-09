// Settings, Recording report (Phase W, W8): how the last recordings went, to read here or to copy
// and send when a recording ends early. Times and the phone's health only, never meeting text.

import SwiftUI

struct RecordingReportView: View {
    @State private var report = ""
    @State private var copied = false

    var body: some View {
        ScrollView {
            Text(report)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
        }
        .navigationTitle("Recording report")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(copied ? "Copied" : "Copy") {
                    UIPasteboard.general.string = report
                    copied = true
                }
                ShareLink(item: report)
            }
        }
        .task { report = RecordingDiary.fullReport() }
    }
}
