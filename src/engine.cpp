// SPDX-License-Identifier: MIT

// The functions that the audio worklet calls. The files of an instrument live in
// the in-memory file system of Emscripten: engine_scan() tells which ones are
// missing, the page downloads them, and engine_load() then finds them all.

#include <sfizz.h>
#include "parser/Parser.h"
#include "parser/ParserListener.h"
#include <absl/strings/str_replace.h>
#include <absl/strings/strip.h>
#include <emscripten/emscripten.h>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <set>
#include <string>
#include <vector>

namespace {

constexpr int blockSize { 128 }; // The fixed block size of the audio worklets

/**
 * Reads from the file system, and remembers the files that were not there.
 */
class RecordingSource : public sfz::FileSource {
public:
    explicit RecordingSource(std::vector<fs::path>& missing)
        : missing_(missing)
    {
    }

    bool findName(const fs::path& directory, std::string& name, std::string& error) const override
    {
        return fileSystem()->findName(directory, name, error);
    }

    absl::optional<ResolvedFile> resolve(const fs::path& directory, const std::string& name) const override
    {
        return fileSystem()->resolve(directory, name);
    }

    std::unique_ptr<sfz::OpenFile> open(const fs::path& path) const override
    {
        auto file = fileSystem()->open(path);
        if (!file)
            missing_.push_back(path);

        return file;
    }

private:
    std::vector<fs::path>& missing_;
};

/**
 * Collects the sample files of the regions. This follows how the synth inherits
 * the opcodes from one header to the next.
 */
class SampleCollector : public sfz::ParserListener {
public:
    void onParseFullBlock(const std::string& header, const std::vector<sfz::Opcode>& opcodes) override
    {
        if (header == "control") {
            defaultPath_ = find(opcodes, "default_path");
        } else if (header == "global") {
            samples_ = { find(opcodes, "sample"), "", "" };
        } else if (header == "master") {
            samples_[1] = find(opcodes, "sample");
            samples_[2].clear();
        } else if (header == "group") {
            samples_[2] = find(opcodes, "sample");
        } else if (header == "region") {
            std::string sample = find(opcodes, "sample");
            for (size_t i = samples_.size(); sample.empty() && i-- > 0;)
                sample = samples_[i];

            if (!sample.empty() && sample[0] != '*')
                samples.insert(defaultPath_ + sample);
        } else if (header == "sample") {
            embedded.insert(find(opcodes, "name"));
        }
    }

    std::set<std::string> samples;
    std::set<std::string> embedded;

private:
    static std::string find(const std::vector<sfz::Opcode>& opcodes, absl::string_view name)
    {
        std::string value;
        for (const sfz::Opcode& opcode : opcodes) {
            if (opcode.name == name)
                value = absl::StrReplaceAll(absl::StripAsciiWhitespace(opcode.value), { { "\\", "/" } });
        }

        return value;
    }

    std::string defaultPath_;
    std::array<std::string, 3> samples_; // <global>, <master> and <group>
};

struct Engine {
    sfizz_synth_t* synth { nullptr };
    sfizz_client_t* client { nullptr };
    std::array<std::vector<float>, 2> output { std::vector<float>(blockSize), std::vector<float>(blockSize) };
    std::string text; // Backs the strings given to JavaScript
    std::string reply;
};

Engine engine;

void appendReply(void*, int, const char*, const char* sig, const sfizz_arg_t* args)
{
    engine.reply.assign(1, sig[0]);
    switch (sig[0]) {
    case 's':
        engine.reply += args[0].s;
        break;
    case 'i':
        engine.reply += std::to_string(args[0].i);
        break;
    case 'f':
        engine.reply += std::to_string(args[0].f);
        break;
    case 'b':
        // The numbers of the bits which are set
        for (uint32_t bit = 0; bit < 8 * args[0].b->size; ++bit) {
            if (args[0].b->data[bit / 8] & (1u << (bit % 8)))
                engine.reply += std::to_string(bit) + ' ';
        }
        break;
    }
}

}

extern "C" {

EMSCRIPTEN_KEEPALIVE void engine_create(float sampleRate)
{
    engine.synth = sfizz_create_synth();
    engine.client = sfizz_create_client(nullptr);
    sfizz_set_receive_callback(engine.client, &appendReply);
    sfizz_set_sample_rate(engine.synth, sampleRate);
    sfizz_set_samples_per_block(engine.synth, blockSize);
}

/**
 * Add a file, with the folders that lead to it.
 */
EMSCRIPTEN_KEEPALIVE bool engine_write_file(const char* path, const uint8_t* data, size_t size)
{
    std::error_code ec;
    fs::create_directories(fs::path(path).parent_path(), ec);
    FILE* file = std::fopen(path, "wb");
    if (!file)
        return false;

    const bool written = std::fwrite(data, 1, size, file) == size;
    return std::fclose(file) == 0 && written;
}

EMSCRIPTEN_KEEPALIVE void engine_remove_file(const char* path)
{
    std::error_code ec;
    fs::remove(path, ec);
}

/**
 * List the files that the instrument needs and does not have, one per line.
 *
 * The samples only come once all the included files are there, since those can
 * change where the samples are.
 */
EMSCRIPTEN_KEEPALIVE const char* engine_scan(const char* path)
{
    std::vector<fs::path> missing;
    SampleCollector collector;
    sfz::Parser parser;
    parser.setFileSource(std::make_shared<RecordingSource>(missing));
    parser.setListener(&collector);
    parser.parseFile(path);

    std::error_code ec;
    const fs::path root = fs::path(path).parent_path();
    if (missing.empty()) {
        for (std::string sample : collector.samples) {
            std::string error;
            if (collector.embedded.count(sample) == 0
                && !sfz::FileSource::fileSystem()->findName(root, sample, error))
                missing.push_back(root / sample);
        }
    }

    std::set<std::string> lines;
    for (const fs::path& file : missing) {
        // In "a/../b.wav", "a" has to exist too
        fs::create_directories(file.parent_path(), ec);
        lines.insert(file.lexically_normal().string());
    }

    engine.text.clear();
    for (const std::string& line : lines)
        engine.text += line + '\n';

    return engine.text.c_str();
}

EMSCRIPTEN_KEEPALIVE bool engine_load(const char* path)
{
    return sfizz_load_file(engine.synth, path);
}

EMSCRIPTEN_KEEPALIVE const char* engine_unknown_opcodes()
{
    char* opcodes = sfizz_get_unknown_opcodes(engine.synth);
    engine.text = opcodes ? opcodes : "";
    std::free(opcodes);
    return engine.text.c_str();
}

/**
 * Send an OSC message without arguments. The reply is its type followed by its
 * value, or an empty string if there is none.
 */
EMSCRIPTEN_KEEPALIVE const char* engine_query(const char* path)
{
    engine.reply.clear();
    sfizz_send_message(engine.synth, engine.client, 0, path, "", nullptr);
    return engine.reply.c_str();
}

EMSCRIPTEN_KEEPALIVE int engine_num_regions() { return sfizz_get_num_regions(engine.synth); }
EMSCRIPTEN_KEEPALIVE int engine_num_voices() { return sfizz_get_num_active_voices(engine.synth); }
EMSCRIPTEN_KEEPALIVE void engine_note_on(int note, float velocity) { sfizz_send_hd_note_on(engine.synth, 0, note, velocity); }
EMSCRIPTEN_KEEPALIVE void engine_note_off(int note, float velocity) { sfizz_send_hd_note_off(engine.synth, 0, note, velocity); }
EMSCRIPTEN_KEEPALIVE void engine_cc(int cc, float value) { sfizz_send_hdcc(engine.synth, 0, cc, value); }
EMSCRIPTEN_KEEPALIVE void engine_pitch_wheel(float value) { sfizz_send_hd_pitch_wheel(engine.synth, 0, value); }
EMSCRIPTEN_KEEPALIVE void engine_aftertouch(float value) { sfizz_send_hd_channel_aftertouch(engine.synth, 0, value); }
EMSCRIPTEN_KEEPALIVE void engine_poly_aftertouch(int note, float value) { sfizz_send_hd_poly_aftertouch(engine.synth, 0, note, value); }
EMSCRIPTEN_KEEPALIVE void engine_all_sound_off() { sfizz_all_sound_off(engine.synth); }

EMSCRIPTEN_KEEPALIVE const float* engine_output(int channel) { return engine.output[channel].data(); }

EMSCRIPTEN_KEEPALIVE void engine_render()
{
    float* channels[] { engine.output[0].data(), engine.output[1].data() };
    sfizz_render_block(engine.synth, channels, 2, blockSize);
}

}
