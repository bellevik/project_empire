import ExpoModulesCore
import Foundation

public class CoreSnapshotModule: Module {
  private let storage = CoreSnapshotFile()

  public func definition() -> ModuleDefinition {
    Name("CoreSnapshot")

    AsyncFunction("read") { () -> String? in
      try storage.read()
    }

    AsyncFunction("write") { (payload: String) in
      try storage.write(payload)
    }

    AsyncFunction("clear") {
      try storage.clear()
    }
  }
}
