import ExpoModulesCore
import Foundation
import LocalAuthentication

public class CoreSnapshotModule: Module {
  private let storage = CoreSnapshotFile()
  private var unlocked = false
  private var authentication: LAContext?

  public func definition() -> ModuleDefinition {
    Name("CoreSnapshot")

    OnAppEntersBackground {
      self.unlocked = false
      self.authentication?.invalidate()
      self.authentication = nil
    }

    AsyncFunction("hasSnapshot") {
      storage.exists
    }.runOnQueue(.main)

    AsyncFunction("unlock") { (promise: Promise) in
      self.unlock(promise)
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
          promise.resolve("unlocked")
        } else {
          let reason = (error as? LAError)?.code
          promise.resolve(reason == .authenticationFailed ? "failed" : "cancelled")
        }
      }
    }
  }
}

private final class CoreLockedException: Exception {
  override var reason: String { "Unlock Core with Touch ID before accessing saved data." }
}
