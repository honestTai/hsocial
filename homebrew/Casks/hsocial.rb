cask "hsocial" do
  version "0.8.2"
  sha256 "5dbfe085a8f4cbab13b88187c4c41d2d0c4178593b444e6cc2c3f5a94e10b12b"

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
