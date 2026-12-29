cask "hsocial" do
  version "0.8.1"
  sha256 "853b16bf6eccda3e10a747aee1fe084471730ab9a54c5d62cb2f10be673dc80e"

  url "https://github.com/honestTai/hsocial/releases/download/v#{version}/hsocial_#{version}_macos_aarch64.dmg"
  name "hsocial"
  desc "Open-source local-first multi-device AI Agent workbench"
  homepage "https://github.com/honestTai/hsocial"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :sonoma"

  app "hsocial.app"

  zap trash: [
    "~/Library/Application Support/studio.honesttai.hsocial",
    "~/Library/Caches/studio.honesttai.hsocial",
    "~/Library/Preferences/studio.honesttai.hsocial.plist",
    "~/Library/Saved Application State/studio.honesttai.hsocial.savedState",
  ]
end
