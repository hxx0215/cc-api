{
  description = "Effect 4 Claude Agent SDK protocol gateway";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      eachSystem = nixpkgs.lib.genAttrs systems;
    in {
      packages = eachSystem (system:
        let
          pkgs = import nixpkgs { inherit system; };
          source = pkgs.lib.cleanSourceWith {
            src = self;
            filter = path: type:
              let
                name = builtins.baseNameOf path;
              in
                !(builtins.elem name [
                  ".direnv"
                  ".corepack"
                  ".env"
                  ".git"
                  "coverage"
                  "dist"
                  "node_modules"
                  "result"
                ]);
          };
          pnpm = pkgs.pnpm_10;
          package = pkgs.stdenv.mkDerivation (finalAttrs: {
            pname = "cc-api";
            version = "0.1.0";
            src = source;

            pnpmDeps = pkgs.fetchPnpmDeps {
              inherit pnpm;
              inherit (finalAttrs) pname version src;
              fetcherVersion = 4;
              hash = "sha256-/2AAC3dL4NNddktemPaYqpodHcl6x1Q4mSsq2AW3Ma0=";
            };

            nativeBuildInputs = [
              pkgs.makeWrapper
              pkgs.nodejs_22
              pkgs.pnpmConfigHook
              pnpm
            ];

            buildPhase = ''
              runHook preBuild
              pnpm check
              pnpm test
              pnpm build
              runHook postBuild
            '';

            installPhase = ''
              runHook preInstall
              pnpm prune --prod
              mkdir -p $out/lib/cc-api $out/bin
              cp -r dist node_modules package.json $out/lib/cc-api/
              makeWrapper ${pkgs.lib.getExe pkgs.nodejs_22} $out/bin/cc-api \
                --add-flags "$out/lib/cc-api/dist/main.js"
              runHook postInstall
            '';

            meta = {
              description = "Private Claude Agent SDK protocol gateway";
              mainProgram = "cc-api";
              platforms = pkgs.lib.platforms.unix;
            };
          });
          container = pkgs.dockerTools.buildLayeredImage {
            name = "cc-api";
            tag = "latest";
            contents = [ package pkgs.cacert ];
            extraCommands = ''
              mkdir -p tmp/cc-api var/lib/cc-api
              chmod 700 tmp/cc-api
            '';
            config = {
              Cmd = [ "${package}/bin/cc-api" ];
              Env = [
                "HOST=0.0.0.0"
                "PORT=8787"
                "NODE_ENV=production"
                "HOME=/tmp/cc-api"
                "SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
              ];
              ExposedPorts = { "8787/tcp" = {}; };
              WorkingDir = "/var/lib/cc-api";
            };
          };
        in {
          default = package;
          cc-api = package;
        } // pkgs.lib.optionalAttrs pkgs.stdenv.isLinux {
          inherit container;
        });

      checks = eachSystem (system: {
        default = self.packages.${system}.default;
      });

      apps = eachSystem (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.default}/bin/cc-api";
          meta.description = "Run the private cc-api gateway";
        };
      });

      devShells = eachSystem (system:
        let
          pkgs = import nixpkgs { inherit system; };
        in {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_22
              pkgs.pnpm_10
              pkgs.direnv
              pkgs.git
            ];
            shellHook = ''
              export COREPACK_HOME="''${COREPACK_HOME:-$PWD/.corepack}"
            '';
          };
        });
    };
}
