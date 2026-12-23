/* The inner loop of native_audio/direct.rs. In C, because build.rs optimises it fully also in
 * debug builds (the Android APK is one), as it does for the stretcher. */

/* out[c] = sum over t of factors[t] * input[t * channels + c] */
void ls_weighted_sum(const float *restrict factors, int taps, const float *restrict input, int channels,
                     float *restrict out) {
    for (int c = 0; c < channels; c++) out[c] = 0.0f;
    for (int t = 0; t < taps; t++) {
        const float factor = factors[t];
        const float *restrict frame = input + (long)t * channels;
        for (int c = 0; c < channels; c++) out[c] += factor * frame[c];
    }
}
