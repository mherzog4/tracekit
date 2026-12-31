class Tracekit < Formula
  desc "Cross-harness coding-agent trajectory debugger and ATIF v2.0 exporter"
  homepage "https://github.com/mherzog4/tracekit"
  version "0.1.0"
  license "MIT"

  # Checksums are filled in by the release workflow after native binaries are published.
  on_macos do
    on_arm do
      url "https://github.com/mherzog4/tracekit/releases/download/v0.1.0/tracekit-darwin-arm64.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000"
    end
    on_intel do
      url "https://github.com/mherzog4/tracekit/releases/download/v0.1.0/tracekit-darwin-x64.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/mherzog4/tracekit/releases/download/v0.1.0/tracekit-linux-arm64.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000"
    end
    on_intel do
      url "https://github.com/mherzog4/tracekit/releases/download/v0.1.0/tracekit-linux-x64.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000"
    end
  end

  def install
    bin.install "tracekit"
  end

  test do
    assert_match "TraceKit", shell_output("#{bin}/tracekit --help")
  end
end
