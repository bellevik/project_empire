import ExpoModulesCore
import Foundation
import LocalAuthentication

public class CoreSnapshotModule: Module {
  private let storage = CoreSnapshotFile()
  private var unlocked = false
  private var authentication: LAContext?
  // The fingerprint that just unlocked Empire, kept for one session renewal within a minute (P05-05), so opening the
  // app asks for Touch ID once. Approvals never use it: they always ask again.
  private var renewal: (context: LAContext, at: Date)?
  private let approvalTag = Data("org.projectempire.core.approval.v1".utf8)

  public func definition() -> ModuleDefinition {
    Name("CoreSnapshot")

    OnAppEntersBackground {
      self.unlocked = false
      self.authentication?.invalidate()
      self.authentication = nil
      self.renewal?.context.invalidate()
      self.renewal = nil
    }

    AsyncFunction("hasSnapshot") {
      storage.exists
    }.runOnQueue(.main)

    AsyncFunction("unlock") { (promise: Promise) in
      self.unlock(promise)
    }.runOnQueue(.main)

    AsyncFunction("signRenewal") { (message: String) -> [String: String] in
      self.signRenewal(message)
    }.runOnQueue(.main)

    AsyncFunction("isUnlocked") {
      unlocked
    }.runOnQueue(.main)

    AsyncFunction("read") { () -> String? in
      try requireUnlock()
      return try storage.read()
    }.runOnQueue(.main)

    AsyncFunction("write") { (payload: String) in
      try requireUnlock()
      try storage.write(payload)
    }.runOnQueue(.main)

    AsyncFunction("clear") {
      try requireUnlock()
      try storage.clear()
    }.runOnQueue(.main)
  }

  private func requireUnlock() throws {
    if !unlocked {
      throw CoreLockedException()
    }
  }

  private func unlock(_ promise: Promise) {
    if authentication != nil {
      promise.resolve("cancelled")
      return
    }
    let context = LAContext()
    context.localizedFallbackTitle = ""
    context.touchIDAuthenticationAllowableReuseDuration = 0
    let policy = LAPolicy.deviceOwnerAuthenticationWithBiometrics
    guard context.canEvaluatePolicy(policy, error: nil), context.biometryType == .touchID else {
      promise.resolve("unavailable")
      return
    }
    authentication = context
    context.evaluatePolicy(policy, localizedReason: "Unlock live and saved Core data") { [weak self] success, error in
      DispatchQueue.main.async {
        guard let self, self.authentication === context else {
          promise.resolve("cancelled")
          return
        }
        self.authentication = nil
        self.unlocked = success
        if success {
          self.renewal?.context.invalidate()
          self.renewal = (context, Date())
          promise.resolve("unlocked")
        } else {
          let reason = (error as? LAError)?.code
          promise.resolve(reason == .authenticationFailed ? "failed" : "cancelled")
        }
      }
    }
  }
}

extension CoreSnapshotModule {
  /// Signs a session renewal with the approval key using the unlock's evaluated context, without a new prompt.
  /// One use, within 60 seconds of the unlock; otherwise "unavailable" and the app asks for Touch ID itself.
  fileprivate func signRenewal(_ message: String) -> [String: String] {
    guard let held = renewal else { return ["status": "unavailable"] }
    renewal = nil
    defer { held.context.invalidate() }
    guard unlocked, Date().timeIntervalSince(held.at) < 60,
          message.hasPrefix("empire-mobile-session-v1\n"), message.hasSuffix("\nrenew") else {
      return ["status": "unavailable"]
    }
    held.context.interactionNotAllowed = true
    let query: [CFString: Any] = [
      kSecClass: kSecClassKey,
      kSecAttrApplicationTag: approvalTag,
      kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef: true,
      kSecUseAuthenticationContext: held.context,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let item else {
      return ["status": "unavailable"]
    }
    var error: Unmanaged<CFError>?
    guard let signed = SecKeyCreateSignature(item as! SecKey, .ecdsaSignatureMessageX962SHA256,
                                             Data(message.utf8) as CFData, &error) as Data? else {
      return ["status": "unavailable"]
    }
    let encoded = signed.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return ["status": "signed", "signature": encoded]
  }
}

private final class CoreLockedException: Exception {
  override var reason: String { "Unlock Core with Touch ID before accessing saved data." }
}
