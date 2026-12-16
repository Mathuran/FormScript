# The kernel container for server-side compiles. One runs per user, started by the CadKernel
# Durable Object in src/server/kernel/cad-kernel.ts.

# Ships sandbox-shim, which @cloudflare/sandbox runs for file operations.
# Keep this tag equal to the installed @cloudflare/sandbox version.
ARG SANDBOX_TOOLS_IMAGE=docker.io/cloudflare/sandbox:1.0.3
FROM ${SANDBOX_TOOLS_IMAGE} AS sandbox-tools

# A dated nightly: only nightlies have the Manifold backend, which the browser build also uses.
# Bump the date deliberately, since a new OpenSCAD can change how models compile.
FROM docker.io/openscad/openscad:dev.2026-12-14

COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim

# Compiles run as this user (uid 10001, KERNEL_USER in cad-kernel.ts), in /work, never as root.
RUN useradd --system --uid 10001 --user-group --create-home --home-dir /home/kernel --shell /usr/sbin/nologin kernel \
  && mkdir -p /work \
  && chown 10001:10001 /work

ENTRYPOINT []
CMD ["sleep", "infinity"]
