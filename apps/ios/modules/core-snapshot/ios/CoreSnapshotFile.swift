import Foundation

struct CoreSnapshotFile {
  private let directory: URL
  private var file: URL { directory.appendingPathComponent("dashboard-v1.json", isDirectory: false) }

  init(root: URL = URL.applicationSupportDirectory) {
    directory = root.appendingPathComponent("EmpireCore", isDirectory: true)
  }

  var exists: Bool { FileManager.default.fileExists(atPath: file.path) }

  func read() throws -> String? {
    do {
      return try String(contentsOf: file, encoding: .utf8)
    } catch CocoaError.fileReadNoSuchFile {
      return nil
    }
  }

  func write(_ payload: String) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var protectedDirectory = directory
    var options = URLResourceValues()
    options.isExcludedFromBackup = true
    try protectedDirectory.setResourceValues(options)
    try Data(payload.utf8).write(to: file, options: [.atomic, .completeFileProtection])
  }

  func clear() throws {
    do {
      try FileManager.default.removeItem(at: file)
    } catch CocoaError.fileNoSuchFile {
      return
    }
  }
}
