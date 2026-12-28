#!/bin/sh
# Validates every shader with vgpu's own compiler, a few at a time.
ls src/shaders/*.wgsl src/vendor/*.wgsl | xargs -P 6 -I{} sh -c \
  'out=$(npx vgpu check --require-validation {} 2>&1) && echo "ok {}" || { echo "failed: {}"; echo "$out" | grep -A3 \"code\" | head -20; exit 1; }'
