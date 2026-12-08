{
  description = "rustycloud development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
    in {
      devShells.${system}.default = pkgs.mkShell {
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
    };
}
