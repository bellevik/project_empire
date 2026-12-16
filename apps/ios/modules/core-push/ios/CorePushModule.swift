import ExpoModulesCore
import UIKit
import UserNotifications

/// Shared between the app delegate subscriber, which receives Apple's callbacks, and the JavaScript module.
final class CorePushState: @unchecked Sendable {
  static let shared = CorePushState()
  private let lock = NSLock()
  private var tokenWaiters: [(String?) -> Void] = []
  private var openedAction: String?
  private var onOpen: (() -> Void)?

  func awaitToken(_ waiter: @escaping (String?) -> Void) {
    lock.withLock { tokenWaiters.append(waiter) }
  }

  func finishRegistration(_ token: String?) {
    let waiters = lock.withLock { () -> [(String?) -> Void] in
      defer { tokenWaiters = [] }
      return tokenWaiters
    }
    waiters.forEach { $0(token) }
  }

  func open(_ actionId: String) {
    let listener = lock.withLock { () -> (() -> Void)? in
      openedAction = actionId
      return onOpen
    }
    listener?()
  }

  func takeOpenedAction() -> String? {
    lock.withLock {
      defer { openedAction = nil }
      return openedAction
    }
  }

  func observe(_ listener: (() -> Void)?) {
    lock.withLock { onOpen = listener }
  }
}

/// Receives the device token and notification taps. A tap is kept until JavaScript takes it,
/// so a notification that launched the app still opens its action.
public class CorePushAppDelegate: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  public func application(_ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
  }

  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    CorePushState.shared.finishRegistration(deviceToken.map { String(format: "%02x", $0) }.joined())
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    CorePushState.shared.finishRegistration(nil)
  }

  public func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .list, .sound])
  }

  public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void) {
    if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
       let actionId = response.notification.request.content.userInfo["action_id"] as? String,
       UUID(uuidString: actionId) != nil {
      CorePushState.shared.open(actionId.lowercased())
    }
    completionHandler()
  }
}

public class CorePushModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CorePush")
    Events("onOpenAction")

    OnStartObserving { [weak self] in
      CorePushState.shared.observe { self?.sendEvent("onOpenAction") }
    }

    OnStopObserving {
      CorePushState.shared.observe(nil)
    }

    /// Asks for permission once, then returns the APNs device token as lowercase hex.
    AsyncFunction("register") { (promise: Promise) in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
        guard granted else {
          promise.resolve(["status": "denied"])
          return
        }
        DispatchQueue.main.async {
          CorePushState.shared.awaitToken { token in
            promise.resolve(token.map { ["status": "registered", "token": $0] } ?? ["status": "failed"])
          }
          UIApplication.shared.registerForRemoteNotifications()
        }
      }
    }

    Function("takeOpenedAction") { () -> String? in
      CorePushState.shared.takeOpenedAction()
    }
  }
}
