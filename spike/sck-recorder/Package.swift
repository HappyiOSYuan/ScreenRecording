// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "sck-recorder",
    platforms: [.macOS(.v15)],
    targets: [
        .executableTarget(name: "sck-recorder", path: "Sources/sck-recorder", swiftSettings: [.swiftLanguageMode(.v5)])
    ]
)
