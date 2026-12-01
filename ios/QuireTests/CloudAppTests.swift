// IQ review: the desktop's price file is built into the app, so the Settings model picker is
// never empty, and with the cloud switch off Apple's model is used and nothing can be sent.

import Foundation
import RecordingKit
import Testing
@testable import Quire

@Test func thePriceFileIsBuiltIntoTheApp() throws {
    let prices = try #require(cloudPrices, "cloud-prices.json must be in the app bundle")
    for provider in CloudProvider.allCases {
        #expect(prices.defaultModel(provider) != nil, "\(provider.rawValue) has a model to start with")
    }
}

@Test @MainActor func withTheSwitchOffAppleIsUsedAndNothingIsSent() async throws {
    let defaults = UserDefaults.standard
    let before = (defaults.object(forKey: cloudAllowedKey), defaults.object(forKey: summaryEngineKey))
    defer {
        defaults.set(before.0, forKey: cloudAllowedKey)
        defaults.set(before.1, forKey: summaryEngineKey)
    }
    defaults.set(false, forKey: cloudAllowedKey)
    defaults.set(CloudProvider.gemini.rawValue, forKey: summaryEngineKey)
    #expect(activeProvider() == nil)
    #expect(currentModel() is AppleModel)
    // Even a request built by hand is refused before it leaves, stand-in or not
    let request = try cloudRequest(.gemini, model: "gemini-2.5-flash-lite", key: "k", instructions: "I", prompt: "P")
    await #expect(throws: TextModelError.unavailable("Cloud services are off.")) { _ = try await cloudSend(request) }
}
