{
  description = "rustycloud: a small self-hosted file cloud in one binary";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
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
        npmDepsHash = "sha256-nohM3jd/VYALpYmmnsQtfd64q42XMNs+u9COZVzgB7s=";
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
      # time in release builds). `rustPkgs` picks the target: native, or a static musl set.
      mkServer = { rustPkgs, frontend }: rustPkgs.rustPlatform.buildRustPackage {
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
      };
    in {
      packages = forAllSystems (pkgs:
        let
          frontend = mkFrontend pkgs;
        in rec {
          rustycloud = mkServer { rustPkgs = pkgs; inherit frontend; };
          rustycloud-web = frontend;
          default = rustycloud;

          # Fully static release binaries (research R16), cross-built from this machine.
          x86_64-linux-musl = mkServer {
            rustPkgs = pkgs.pkgsCross.musl64.pkgsStatic;
            inherit frontend;
          };
          aarch64-linux-musl = mkServer {
            rustPkgs = pkgs.pkgsCross.aarch64-multiplatform-musl.pkgsStatic;
            inherit frontend;
          };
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
          ];

          RUST_SRC_PATH = "${pkgs.rustPlatform.rustLibSrc}";
        };
      });
    };
}
