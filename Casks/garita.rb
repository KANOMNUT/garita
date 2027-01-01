cask "garita" do
  version "2.4.2"
  # Bumped by .github/workflows/homebrew.yml through a pull request once a release is
  # published; by hand only as the fallback in docs/homebrew-tap-setup.md.
  sha256 "77d4a894d7ae134d71c196c911f2141042f031e0497b343af4fda2bb425fd032"

  url "https://github.com/KANOMNUT/garita/releases/download/v#{version}/Garita-macOS-arm64.dmg"
  name "Garita"
  desc "Kubernetes cluster management desktop app"
  homepage "https://github.com/KANOMNUT/garita"
  # The app updates itself (Settings → Updates).
  auto_updates true

  # The published DMG is Apple Silicon only.
  depends_on arch: :arm64
  depends_on macos: ">= :monterey"

  app "Garita.app"
  binary "#{appdir}/Garita.app/Contents/MacOS/garita"

  # Ad-hoc signed, not notarized: clear the quarantine flag.
  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-rd", "com.apple.quarantine", "#{appdir}/Garita.app"]
  end

  # New identifier only: never the legacy com.watchtower.app dirs, so removing
  # Garita never destroys a still-installed v1.
  zap trash: [
    "~/Library/Application Support/io.github.kanomnut.garita",
    "~/Library/Caches/io.github.kanomnut.garita",
    "~/Library/Logs/io.github.kanomnut.garita",
    "~/Library/Saved Application State/io.github.kanomnut.garita.savedState",
    "~/Library/WebKit/io.github.kanomnut.garita",
  ]
end
