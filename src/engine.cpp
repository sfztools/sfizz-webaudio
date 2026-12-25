// SPDX-License-Identifier: MIT

// The functions that the audio worklet calls. The files of an instrument live in
// the in-memory file system of Emscripten. After engine_load(), the page downloads
// the files that engine_missing_files() tells, and loads again.

#include <sfizz.h>
#include <emscripten/emscripten.h>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <set>
#include <string>
#include <system_error>
#include <vector>

namespace fs = std::filesystem;

namespace {

constexpr int blockSize { 128 }; // The fixed block size of the audio worklets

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

EMSCRIPTEN_KEEPALIVE bool engine_load(const char* path)
{
    return sfizz_load_file(engine.synth, path);
}

/**
 * List the files that the last load did not find, one per line.
 */
EMSCRIPTEN_KEEPALIVE const char* engine_missing_files()
{
    std::set<std::string> lines;
    const int count = static_cast<int>(sfizz_get_num_missing_files(engine.synth));
    for (int i = 0; i < count; ++i) {
        const fs::path file = sfizz_get_missing_file(engine.synth, i);
        // In "a/../b.wav", "a" has to exist too
        std::error_code ec;
        fs::create_directories(file.parent_path(), ec);
        lines.insert(file.lexically_normal().string());
    }

    engine.text.clear();
    for (const std::string& line : lines)
        engine.text += line + '\n';

    return engine.text.c_str();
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
