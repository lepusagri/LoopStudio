// LoopStudio: the Android audio engine on Oboe (see src/native_audio/android_oboe.rs).
//
// The output stream's callback reads the input stream without waiting at the start of each
// block (one burst stays in the input as a cushion), then lets Rust render the block. Both
// streams ask for LowLatency and Exclusive; Oboe applies its device quirks, converts format,
// channels and rate where the device needs it, and with the performance hint tells Android how
// long the callback takes, so the CPU is not clocked down under the amp models.

// Before Oboe: its FullDuplexStream.h uses memset without including <cstring>.
#include <cstring>

#include <oboe/Oboe.h>
#include <oboe/OboeExtensions.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <ctime>
#include <memory>
#include <mutex>
#include <vector>

extern "C" {
typedef void (*ls_render_fn)(void *user, float *out, int32_t frames, int32_t channels,
                             double latency);
typedef void (*ls_input_fn)(void *user, const float *in, int32_t frames, int32_t channels,
                            double captured);
typedef void (*ls_error_fn)(void *user, int32_t code);
}

namespace {

// Rate of the input differs from the output's: monitoring needs the same on both.
constexpr int32_t kRateMismatch = -1000;

double monotonic() {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<double>(ts.tv_sec) + static_cast<double>(ts.tv_nsec) * 1e-9;
}

enum DiagIndex {
    kOutMode,
    kOutSharing,
    kInMode,
    kInSharing,
    kBurst,
    kBuffer,
    kCapacity,
    kRate,
    kOutXruns,
    kInXruns,
    kOutMmap,
    kInMmap,
    kInShort,
    kInDropped,
    kDiagCount
};

std::atomic<int64_t> gDiag[kDiagCount];

void setDiag(int index, int64_t value) { gDiag[index].store(value, std::memory_order_relaxed); }

int64_t modeCode(oboe::PerformanceMode mode) {
    switch (mode) {
        case oboe::PerformanceMode::None: return 1;
        case oboe::PerformanceMode::PowerSaving: return 2;
        case oboe::PerformanceMode::LowLatency: return 3;
        default: return 0;
    }
}

int64_t sharingCode(oboe::SharingMode mode) {
    return mode == oboe::SharingMode::Exclusive ? 2 : 1;
}

class ErrorRelay : public oboe::AudioStreamErrorCallback {
public:
    ErrorRelay(ls_error_fn fn, void *user) : mFn(fn), mUser(user) {}
    void onErrorAfterClose(oboe::AudioStream *, oboe::Result error) override {
        if (mFn) mFn(mUser, static_cast<int32_t>(error));
    }

private:
    ls_error_fn mFn;
    void *mUser;
};

struct Input {
    std::shared_ptr<oboe::AudioStream> stream;
    std::unique_ptr<ErrorRelay> errors;
    ls_input_fn fn = nullptr;
    void *user = nullptr;
    std::vector<float> buffer;
    int32_t channels = 1;
    double rate = 48000;
    // Whether the first block with its cushion arrived and the backlog before it was dropped.
    bool started = false;

    void dropFrames(int32_t count) {
        gDiag[kInDropped].fetch_add(count, std::memory_order_relaxed);
        int32_t room = static_cast<int32_t>(buffer.size()) / channels;
        while (count > 0) {
            auto read = stream->read(buffer.data(), std::min(count, room), 0);
            if (!read || read.value() <= 0) break;
            count -= read.value();
        }
    }

    void pump(int32_t frames, int32_t burst) {
        auto available = stream->getAvailableFrames();
        if (!available) return;
        int32_t backlog = available.value();
        int32_t target = frames + burst;
        if (!started) {
            if (backlog < target) return;
            started = true;
            dropFrames(backlog - target);
        } else if (backlog > target + burst) {
            dropFrames(backlog - target);
        }
        int64_t first = stream->getFramesRead();
        double captured;
        auto ts = stream->getTimestamp(CLOCK_MONOTONIC);
        if (ts) {
            captured = static_cast<double>(ts.value().timestamp) * 1e-9 +
                       static_cast<double>(first - ts.value().position) / rate;
        } else {
            int64_t waiting = std::max<int64_t>(0, stream->getFramesWritten() - first);
            captured = monotonic() - static_cast<double>(waiting) / rate;
        }
        int32_t want = std::min(frames, static_cast<int32_t>(buffer.size()) / channels);
        auto read = stream->read(buffer.data(), want, 0);
        int32_t got = read ? read.value() : 0;
        if (got < want) gDiag[kInShort].fetch_add(want - got, std::memory_order_relaxed);
        auto xruns = stream->getXRunCount();
        if (xruns) setDiag(kInXruns, xruns.value());
        if (got > 0) fn(user, buffer.data(), got, channels, captured);
    }
};

class Engine : public oboe::AudioStreamDataCallback, public oboe::AudioStreamErrorCallback {
public:
    std::shared_ptr<oboe::AudioStream> out;
    ls_render_fn render = nullptr;
    void *renderUser = nullptr;
    ls_error_fn error = nullptr;
    void *errorUser = nullptr;
    std::mutex inputMutex;
    std::unique_ptr<Input> input;
    int32_t xruns = 0;

    oboe::DataCallbackResult onAudioReady(oboe::AudioStream *stream, void *data,
                                          int32_t frames) override {
        int32_t channels = std::max(1, stream->getChannelCount());
        int32_t burst = std::max(16, stream->getFramesPerBurst());
        double rate = std::max(1, stream->getSampleRate());
        {
            std::unique_lock<std::mutex> lock(inputMutex, std::try_to_lock);
            if (lock.owns_lock() && input) input->pump(frames, burst);
        }
        // When the first frame of this block is heard.
        int64_t written = stream->getFramesWritten();
        double latency;
        auto ts = stream->getTimestamp(CLOCK_MONOTONIC);
        if (ts) {
            double heard = static_cast<double>(ts.value().timestamp) * 1e-9 +
                           static_cast<double>(written - ts.value().position) / rate;
            latency = std::max(0.0, heard - monotonic());
        } else {
            latency = std::max<int64_t>(0, written - stream->getFramesRead()) / rate;
        }
        render(renderUser, static_cast<float *>(data), frames, channels, latency);
        // An underrun: one burst more of buffer, up to the capacity.
        auto count = stream->getXRunCount();
        if (count && count.value() > xruns) {
            xruns = count.value();
            setDiag(kOutXruns, xruns);
            int32_t size = stream->getBufferSizeInFrames() + burst;
            if (size <= stream->getBufferCapacityInFrames()) {
                auto set = stream->setBufferSizeInFrames(size);
                if (set) setDiag(kBuffer, set.value());
            }
        }
        return oboe::DataCallbackResult::Continue;
    }

    void onErrorAfterClose(oboe::AudioStream *, oboe::Result result) override {
        if (error) error(errorUser, static_cast<int32_t>(result));
    }

    std::unique_ptr<Input> takeInput() {
        std::lock_guard<std::mutex> lock(inputMutex);
        return std::move(input);
    }
};

void closeInput(std::unique_ptr<Input> input) {
    if (!input) return;
    input->stream->requestStop();
    input->stream->close();
    setDiag(kInMode, 0);
    setDiag(kInSharing, 0);
    setDiag(kInMmap, 0);
}

}  // namespace

extern "C" {

// Opens and starts the output; null on failure, with Oboe's result in *result.
void *ls_oboe_open_output(int32_t deviceId, int32_t rate, int32_t channels, int32_t bufferFrames,
                          ls_render_fn render, void *renderUser, ls_error_fn error,
                          void *errorUser, int32_t *result) {
    auto engine = new Engine();
    engine->render = render;
    engine->renderUser = renderUser;
    engine->error = error;
    engine->errorUser = errorUser;
    oboe::AudioStreamBuilder builder;
    builder.setDirection(oboe::Direction::Output)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)
        ->setFormat(oboe::AudioFormat::Float)
        ->setFormatConversionAllowed(true)
        ->setChannelCount(channels)
        ->setChannelConversionAllowed(true)
        ->setSampleRate(rate)
        ->setSampleRateConversionQuality(oboe::SampleRateConversionQuality::Medium)
        ->setDataCallback(engine)
        ->setErrorCallback(engine);
    if (deviceId >= 0) builder.setDeviceId(deviceId);
    oboe::Result opened = builder.openStream(engine->out);
    if (opened != oboe::Result::OK) {
        *result = static_cast<int32_t>(opened);
        delete engine;
        return nullptr;
    }
    auto &out = engine->out;
    out->setPerformanceHintEnabled(true);
    int32_t burst = std::max(16, out->getFramesPerBurst());
    int32_t wanted = bufferFrames > 0 ? std::max(1, (bufferFrames + burst - 1) / burst) * burst
                                      : 2 * burst;
    auto size = out->setBufferSizeInFrames(std::min(wanted, out->getBufferCapacityInFrames()));
    for (auto &d : gDiag) d.store(0, std::memory_order_relaxed);
    setDiag(kOutMode, modeCode(out->getPerformanceMode()));
    setDiag(kOutSharing, sharingCode(out->getSharingMode()));
    setDiag(kOutMmap, oboe::OboeExtensions::isMMapUsed(out.get()) ? 1 : 0);
    setDiag(kBurst, burst);
    setDiag(kBuffer, size ? size.value() : out->getBufferSizeInFrames());
    setDiag(kCapacity, out->getBufferCapacityInFrames());
    setDiag(kRate, out->getSampleRate());
    oboe::Result started = out->requestStart();
    if (started != oboe::Result::OK) {
        *result = static_cast<int32_t>(started);
        out->close();
        delete engine;
        return nullptr;
    }
    *result = 0;
    return engine;
}

int32_t ls_oboe_output_rate(void *engine) {
    return static_cast<Engine *>(engine)->out->getSampleRate();
}

// Stops and closes the output and an attached input, and frees the engine.
void ls_oboe_close_output(void *handle) {
    auto engine = static_cast<Engine *>(handle);
    engine->out->requestStop();
    engine->out->close();
    closeInput(engine->takeInput());
    delete engine;
}

// Opens and starts the input and lets the output's callback read it; Oboe's result (0: OK),
// or kRateMismatch.
int32_t ls_oboe_attach_input(void *handle, int32_t deviceId, int32_t rate, int32_t channels,
                             ls_input_fn fn, void *user, ls_error_fn error, void *errorUser) {
    auto engine = static_cast<Engine *>(handle);
    auto input = std::make_unique<Input>();
    input->errors = std::make_unique<ErrorRelay>(error, errorUser);
    oboe::AudioStreamBuilder builder;
    builder.setDirection(oboe::Direction::Input)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)
        ->setInputPreset(oboe::InputPreset::Unprocessed)
        ->setFormat(oboe::AudioFormat::Float)
        ->setFormatConversionAllowed(true)
        ->setChannelCount(channels)
        ->setChannelConversionAllowed(true)
        ->setSampleRate(rate)
        ->setSampleRateConversionQuality(oboe::SampleRateConversionQuality::Medium)
        // Capacity for a few output buffers, so a late output callback loses nothing.
        ->setBufferCapacityInFrames(std::max(2048, 4 * engine->out->getBufferCapacityInFrames()))
        ->setErrorCallback(input->errors.get());
    if (deviceId >= 0) builder.setDeviceId(deviceId);
    oboe::Result opened = builder.openStream(input->stream);
    if (opened != oboe::Result::OK) return static_cast<int32_t>(opened);
    if (input->stream->getSampleRate() != engine->out->getSampleRate()) {
        input->stream->close();
        return kRateMismatch;
    }
    input->fn = fn;
    input->user = user;
    input->channels = std::max(1, input->stream->getChannelCount());
    input->rate = input->stream->getSampleRate();
    // Room for 8192 frames: more than any burst or block.
    input->buffer.assign(static_cast<size_t>(8192 * input->channels), 0.0f);
    setDiag(kInMode, modeCode(input->stream->getPerformanceMode()));
    setDiag(kInSharing, sharingCode(input->stream->getSharingMode()));
    setDiag(kInMmap, oboe::OboeExtensions::isMMapUsed(input->stream.get()) ? 1 : 0);
    setDiag(kInXruns, 0);
    setDiag(kInShort, 0);
    setDiag(kInDropped, 0);
    oboe::Result started = input->stream->requestStart();
    if (started != oboe::Result::OK) {
        input->stream->close();
        return static_cast<int32_t>(started);
    }
    std::unique_ptr<Input> previous;
    {
        std::lock_guard<std::mutex> lock(engine->inputMutex);
        previous = std::move(engine->input);
        engine->input = std::move(input);
    }
    closeInput(std::move(previous));
    return 0;
}

// Detaches, stops and closes the input (nothing if none is attached).
void ls_oboe_detach_input(void *handle) {
    closeInput(static_cast<Engine *>(handle)->takeInput());
}

// The diagnostics, in the order of DiagIndex.
void ls_oboe_diagnostics(int64_t *values, int32_t count) {
    for (int32_t i = 0; i < count && i < kDiagCount; i++) {
        values[i] = gDiag[i].load(std::memory_order_relaxed);
    }
}

const char *ls_oboe_result_text(int32_t result) {
    if (result == kRateMismatch) return "rate mismatch";
    return oboe::convertToText(static_cast<oboe::Result>(result));
}

}  // extern "C"
