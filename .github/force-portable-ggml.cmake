# whisper-rs-sys forwards CMAKE_* variables, so inject this after project().
# Avoid specializing native code for the CI runner; the x64 baseline retains AVX2.
set(GGML_NATIVE OFF CACHE BOOL "Build without host CPU specialization" FORCE)
# llama.cpp is only used offline here, so its HTTPS download support is not needed. Leaving it on
# breaks builds when the machine's OpenSSL headers are newer than the bundled HTTP library expects.
set(LLAMA_OPENSSL OFF CACHE BOOL "No HTTPS support needed" FORCE)
