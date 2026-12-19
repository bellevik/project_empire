import ExpoModulesCore
import Foundation
import LocalAuthentication
import Security

/// Holds one P-256 key in the Secure Enclave. Its private key signs only after Touch ID with the
/// fingerprints enrolled when the key was created, and never leaves the device.
public class CoreApprovalModule: Module {
  private let tag = Data("org.projectempire.core.approval.v1".utf8)
  private var authentication: LAContext?

  public func definition() -> ModuleDefinition {
    Name("CoreApproval")

    OnAppEntersBackground {
      self.authentication?.invalidate()
      self.authentication = nil
    }

    AsyncFunction("createKey") { () -> String? in
      try self.createKey()
    }

    AsyncFunction("deleteKey") {
      self.deleteKey()
    }

    AsyncFunction("randomUUID") { () -> String in
      UUID().uuidString.lowercased()
    }

    AsyncFunction("sign") { (message: String, reason: String, promise: Promise) in
      self.sign(message, reason: reason, promise: promise)
    }.runOnQueue(.main)
  }

  private func accessControl() -> SecAccessControl? {
    SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
      [.privateKeyUsage, .biometryCurrentSet], nil)
  }

  private func deleteKey() {
    SecItemDelete([
      kSecClass: kSecClassKey,
      kSecAttrApplicationTag: tag,
      kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
    ] as CFDictionary)
  }

  /// Replaces any existing key and returns the new public key as an unpadded base64url X9.63 point,
  /// or nil when this device cannot hold a biometric Secure Enclave key.
  private func createKey() throws -> String? {
    deleteKey()
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
          context.biometryType == .touchID, let access = accessControl() else {
      return nil
    }
    let attributes: [CFString: Any] = [
      kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits: 256,
      kSecAttrTokenID: kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs: [
        kSecAttrIsPermanent: true,
        kSecAttrApplicationTag: tag,
        kSecAttrAccessControl: access,
      ] as [CFString: Any],
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error),
          let publicKey = SecKeyCopyPublicKey(key),
          let point = SecKeyCopyExternalRepresentation(publicKey, &error) as Data?,
          point.count == 65 else {
      deleteKey()
      return nil
    }
    return base64url(point)
  }

  private func sign(_ message: String, reason: String, promise: Promise) {
    if authentication != nil {
      promise.resolve(["status": "busy"])
      return
    }
    let context = LAContext()
    context.localizedFallbackTitle = ""
    context.touchIDAuthenticationAllowableReuseDuration = 0
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
          context.biometryType == .touchID, let access = accessControl() else {
      promise.resolve(["status": "unavailable"])
      return
    }
    authentication = context
    // A fresh evaluation per approval: the unlock that opened Core is never reused here.
    context.evaluateAccessControl(access, operation: .useKeySign, localizedReason: reason) { [weak self] success, error in
      DispatchQueue.main.async {
        guard let self, self.authentication === context else {
          promise.resolve(["status": "cancelled"])
          return
        }
        self.authentication = nil
        guard success else {
          let code = (error as? LAError)?.code
          promise.resolve(["status": code == .authenticationFailed ? "failed" : "cancelled"])
          return
        }
        DispatchQueue.global(qos: .userInitiated).async {
          promise.resolve(self.signature(for: Data(message.utf8), context: context))
        }
      }
    }
  }

  private func signature(for message: Data, context: LAContext) -> [String: String] {
    let query: [CFString: Any] = [
      kSecClass: kSecClassKey,
      kSecAttrApplicationTag: tag,
      kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef: true,
      kSecUseAuthenticationContext: context,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let item else {
      return ["status": "key_invalid"]
    }
    let key = item as! SecKey
    var error: Unmanaged<CFError>?
    guard let signed = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data? else {
      return ["status": "key_invalid"]
    }
    return ["status": "signed", "signature": base64url(signed)]
  }

  private func base64url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
