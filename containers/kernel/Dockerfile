# The kernel container for server-side compiles. One runs per user, started by the CadKernel
# Durable Object in src/server/kernel/cad-kernel.ts.

# Ships sandbox-shim, which @cloudflare/sandbox runs for file operations.
# Keep this tag equal to the installed @cloudflare/sandbox version.
ARG SANDBOX_TOOLS_IMAGE=docker.io/cloudflare/sandbox:1.0.3
FROM ${SANDBOX_TOOLS_IMAGE} AS sandbox-tools

# Pinned, like the OpenSCAD nightly, because a new release can change how models build.
FROM docker.io/library/python:3.13-slim-trixie AS build123d
ARG BUILD123D_VERSION=0.14.0
# A network that intercepts TLS can pass its CA as the optional build secret pip-ca; it is not
# kept in the image.
RUN --mount=type=secret,id=pip-ca,required=false \
  if [ -f /run/secrets/pip-ca ]; then export PIP_CERT=/run/secrets/pip-ca; fi \
  && /usr/local/bin/python3.13 -m venv /opt/build123d \
  && /opt/build123d/bin/pip install --no-cache-dir "build123d==${BUILD123D_VERSION}"

# The JSCAD kernel: Node with a pinned @jscad/modeling, the same version the browser bundles
# (package.json). Node is built on the same Debian release and copied in below.
FROM docker.io/library/node:22-trixie-slim AS jscad
ARG JSCAD_MODELING_VERSION=2.13.0
RUN --mount=type=secret,id=pip-ca,required=false \
  if [ -f /run/secrets/pip-ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/pip-ca; fi \
  && mkdir -p /opt/jscad \
  && cd /opt/jscad \
  && npm init -y > /dev/null \
  && npm install --no-audit --no-fund --omit=dev "@jscad/modeling@${JSCAD_MODELING_VERSION}"

# A dated nightly: only nightlies have the Manifold backend, which the browser build also uses.
# Bump the date deliberately, since a new OpenSCAD can change how models compile.
FROM docker.io/openscad/openscad:dev.2026-12-14

COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim

# The build123d kernel: Python with build123d (OpenCascade B-rep) in its own virtual environment,
# built on the official Python image for the same Debian release and copied in below.
COPY --from=build123d /usr/local/bin/python3.13 /usr/local/bin/python3.13
COPY --from=build123d /usr/local/lib/libpython3.13.so.1.0 /usr/local/lib/
COPY --from=build123d /usr/local/lib/python3.13 /usr/local/lib/python3.13
COPY --from=build123d /opt/build123d /opt/build123d
COPY run_build123d.py /opt/formscript/run_build123d.py
# Stress tests, for parts from any kernel. They use the NumPy, SciPy and Pillow that build123d brings.
COPY run_stress.py /opt/formscript/run_stress.py

# OpenSCAD libraries, such as BOSL2 for `include <BOSL2/std.scad>`, in OpenSCAD's built-in
# library folder, so no environment variable is needed. They are the same vendored copies the
# browser compiler loads; pnpm vendor:bosl2 updates them.
COPY libraries/ /usr/local/share/openscad/libraries/
# OpenCascade needs libGL, which this image has for OpenSCAD and the slim Python image lacks,
# so the import is checked here.
RUN ldconfig && /opt/build123d/bin/python -c "import build123d, numpy, scipy, PIL"

# The JSCAD kernel: run_jscad.cjs runs the model under Node's permission model, so it can read
# only the library and its own job folder (src/server/kernel/cad-kernel.ts sets the flags).
COPY --from=jscad /usr/local/bin/node /usr/local/bin/node
COPY --from=jscad /opt/jscad /opt/jscad
COPY run_jscad.cjs /opt/formscript/run_jscad.cjs
RUN node -e "require('/opt/jscad/node_modules/@jscad/modeling')"

# Compiles run as this user (uid 10001, KERNEL_USER in cad-kernel.ts), in /work, never as root.
RUN useradd --system --uid 10001 --user-group --create-home --home-dir /home/kernel --shell /usr/sbin/nologin kernel \
  && mkdir -p /work \
  && chown 10001:10001 /work

ENTRYPOINT []
CMD ["sleep", "infinity"]
