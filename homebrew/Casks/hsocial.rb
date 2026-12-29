cask "hsocial" do
  version "0.8.0"
  sha256 "0995fc5d73a343a1c41de09c32280e01f2d466ce9e6c7e330ce7eed3fa9e9b2c"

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
