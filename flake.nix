{
  description = "rustycloud: a small self-hosted file cloud in one binary";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    # The official Rust release binaries, with the standard library prebuilt for the musl
    # targets of the static release binaries (mkStaticServer).
    fenix = {
      url = "github:nix-community/fenix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { self, nixpkgs, fenix }:
    let
      lib = nixpkgs.lib;
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f: lib.genAttrs systems (system: f (import nixpkgs { inherit system; }));

      version = (lib.importTOML ./Cargo.toml).workspace.package.version;

      # The web UI, built once on the build machine: it is plain HTML/JS/CSS whatever the
      # target of the server binary.
      mkFrontend = pkgs: pkgs.buildNpmPackage {
        pname = "rustycloud-web";
        inherit version;
        # Flakes only see files tracked by git, so node_modules/, dist/ and local data are
        # left out automatically.
        src = ./frontend;
        npmDepsHash = "sha256-GyX7TJgc6RCac2BE0+UUD88G7XZcuDAmd39IXxu5yq0=";
        nodejs = pkgs.nodejs_24;
        # `npm run build` (copy PDF.js data files, tsc -b, vite build) runs in the build phase;
        # only dist/ is kept.
        installPhase = ''
          runHook preInstall
          cp -r dist $out
          rm -f $out/.gitkeep
          runHook postInstall
        '';
      };

      # The server with the web UI embedded (rust-embed reads ../../frontend/dist at compile
      # time in release builds). `extra` overrides the build for the static binaries.
      mkServer = { rustPlatform, frontend, extra ? { } }: rustPlatform.buildRustPackage ({
        pname = "rustycloud";
        inherit version;
        src = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [ ./Cargo.toml ./Cargo.lock ./crates ];
        };
        cargoLock.lockFile = ./Cargo.lock;
        cargoBuildFlags = [ "--package" "rustycloud" ];
        preBuild = ''
          # nixpkgs' cargo hook links SQLite from the system by default; rustycloud bundles it
          # so the binary stays self-contained (FR-021).
          export LIBSQLITE3_SYS_USE_PKG_CONFIG=0
          mkdir -p frontend
          cp -r ${frontend} frontend/dist
          chmod -R u+w frontend/dist
        '';
        # The test suite (integration tests over loopback) is a quality gate run with
        # `cargo test` in the dev shell; it cannot run for cross targets anyway.
        doCheck = false;
        meta = {
          description = "A small self-hosted file cloud: web UI and WebDAV in one binary";
          mainProgram = "rustycloud";
          platforms = lib.platforms.linux;
        };
      } // extra);

      # Fully static release binaries (research R16) for a musl `target`, cross-built from any
      # Linux machine. The Rust toolchain is the official release (fenix) with the target's
      # standard library prebuilt, and cargo-zigbuild compiles C (the bundled SQLite) and links
      # with Zig, so nothing but rustycloud itself is compiled: no cross gcc or rustc from source.
      mkStaticServer = { pkgs, frontend, target }:
        let
          fenixPkgs = fenix.packages.${pkgs.stdenv.hostPlatform.system};
          toolchain = fenixPkgs.combine [
            fenixPkgs.stable.cargo
            fenixPkgs.stable.rustc
            fenixPkgs.targets.${target}.stable.rust-std
          ];
        in mkServer {
          rustPlatform = pkgs.makeRustPlatform { cargo = toolchain; rustc = toolchain; };
          inherit frontend;
          extra = {
            pname = "rustycloud-static-${target}";
            nativeBuildInputs = [ pkgs.cargo-zigbuild pkgs.zig ];
            # Rust targets for musl link statically by default. Symbols are stripped by the
            # linker, because the build machine's strip may not read the target's ELF files.
            CARGO_PROFILE_RELEASE_STRIP = "symbols";
            dontStrip = true;
            dontPatchELF = true;
            buildPhase = ''
              runHook preBuild
              # Zig and cargo-zigbuild keep caches under $HOME, which the build sandbox lacks.
              export HOME=$TMPDIR
              export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/zig-cache ZIG_LOCAL_CACHE_DIR=$TMPDIR/zig-cache
              cargo zigbuild --release --frozen --target ${target} --package rustycloud
              runHook postBuild
            '';
            installPhase = ''
              runHook preInstall
              install -Dm755 "''${CARGO_TARGET_DIR:-target}/${target}/release/rustycloud" \
                $out/bin/rustycloud
              runHook postInstall
            '';
          };
        };

      # The container image (specs/005-docker-deployment, research R1-R3, R5, R7): nothing but the
      # static binary and an empty /data owned by the unprivileged user. No shell, no libc.
      # `server` must be a static musl build; `arch` is the OCI architecture (amd64, arm64).
      mkImage = { pkgs, server, arch }: pkgs.dockerTools.buildLayeredImage {
        name = "ghcr.io/jesuspinar/rustycloud";
        tag = version;
        architecture = arch;
        contents = [ server ];
        # /data must exist and belong to the image's user, so that a new named volume (which
        # Docker and Podman initialize from the image) is writable with no setup.
        fakeRootCommands = ''
          mkdir -p data
          chown 10001:10001 data
          chmod 0700 data
        '';
        enableFakechroot = false;
        config = {
          User = "10001:10001";
          Entrypoint = [ "/bin/rustycloud" ];
          Cmd = [ "serve" ];
          WorkingDir = "/";
          Env = [
            "PATH=/bin"
            "RUSTYCLOUD_DATA_DIR=/data"
            "RUSTYCLOUD_LISTEN=0.0.0.0:8080"
          ];
          ExposedPorts."8080/tcp" = { };
          StopSignal = "SIGTERM";
          # Durations in nanoseconds. No VOLUME on purpose: a forgotten mount is then detected
          # and warned about instead of silently becoming an anonymous volume (research R7).
          Healthcheck = {
            Test = [ "CMD" "/bin/rustycloud" "healthcheck" ];
            Interval = 30000000000;
            Timeout = 5000000000;
            StartPeriod = 10000000000;
            Retries = 3;
          };
          Labels = {
            "org.opencontainers.image.title" = "rustycloud";
            "org.opencontainers.image.description" =
              "A small self-hosted file cloud: web UI and WebDAV in one binary";
            "org.opencontainers.image.version" = version;
            "org.opencontainers.image.source" = "https://github.com/jesuspinar/rustycloud";
            "org.opencontainers.image.licenses" = "MIT";
            "org.opencontainers.image.revision" = self.rev or self.dirtyRev or "dirty";
          };
        };
      };
    in {
      packages = forAllSystems (pkgs:
        let
          frontend = mkFrontend pkgs;
        in rec {
          rustycloud = mkServer { inherit (pkgs) rustPlatform; inherit frontend; };
          rustycloud-web = frontend;
          default = rustycloud;

          # Fully static release binaries (research R16), cross-built from this machine.
          x86_64-linux-musl = mkStaticServer {
            inherit pkgs frontend;
            target = "x86_64-unknown-linux-musl";
          };
          aarch64-linux-musl = mkStaticServer {
            inherit pkgs frontend;
            target = "aarch64-unknown-linux-musl";
          };

          # Container images around the static binaries (docs/docker.md). `docker-image` is the
          # one for this machine: `nix build .#docker-image && docker load < result`.
          docker-image-amd64 = mkImage { inherit pkgs; server = x86_64-linux-musl; arch = "amd64"; };
          docker-image-arm64 = mkImage { inherit pkgs; server = aarch64-linux-musl; arch = "arm64"; };
          docker-image =
            if pkgs.stdenv.hostPlatform.isAarch64 then docker-image-arm64 else docker-image-amd64;
        });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            # Rust toolchain
            cargo
            rustc
            clippy
            rustfmt
            rust-analyzer

            # Web UI build (Node.js is a build-time tool only), dependency audit, WebDAV conformance
            nodejs_24
            cargo-deny
            litmus

            # Spec Kit's .specify/scripts need python3 (with PyYAML) and jq
            (python3.withPackages (ps: [ ps.pyyaml ]))
            jq

            # Release only: pushes the container images and builds their multi-architecture
            # index without a Docker daemon (scripts/release-image.sh). Not part of rustycloud.
            crane
          ];

          RUST_SRC_PATH = "${pkgs.rustPlatform.rustLibSrc}";
        };
      });
    };
}
