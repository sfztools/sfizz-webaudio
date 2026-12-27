// SPDX-License-Identifier: MIT

// The functions that the audio worklet calls. The files of an instrument live in
// a memory source of sfizz. After engine_load(), the page downloads the files that
// engine_missing_files() tells, and loads again.

#include <sfizz.h>
#include <emscripten/emscripten.h>
#include <array>
#include <string>

namespace {

constexpr int blockSize { 128 }; // The fixed block size of the audio worklets

struct Engine {
    sfizz_synth_t* synth { nullptr };
    sfizz_client_t* client { nullptr };
    sfizz_file_source_t* files { nullptr };
    std::array<std::array<float, blockSize>, 2> output {};
    std::string text; // Backs the strings given to JavaScript
    std::string reply;
};

Engine engine;

/**
 * A count in the instrument of the last load, such as "/num_regions".
 */
int queryCount(const char* path)
{
    sfizz_value_t value = sfizz_value_int(0);
    sfizz_query_instrument(engine.synth, path, &value);
    return value.i;
}

/**
 * List numbered texts of the last load, one per line, such as "/missing_file0",
 * "/missing_file1" and so on for the prefix "/missing_file".
 */
const char* queryList(const char* countPath, const std::string& prefix)
{
    engine.text.clear();
    const int count = queryCount(countPath);
    for (int i = 0; i < count; ++i) {
        sfizz_value_t value;
        const std::string path = prefix + std::to_string(i);
        if (sfizz_query_instrument(engine.synth, path.c_str(), &value) && value.type == 's') {
            engine.text += value.s;
            engine.text += '\n';
        }
    }

    return engine.text.c_str();
}

void storeReply(void*, int, const char*, const char* sig, const sfizz_arg_t* args)
{
    if (!sig || !sig[0])
        return;

    engine.reply.assign(1, sig[0]);
    switch (sig[0]) {
    case 's':
        if (args[0].s)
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
    engine.files = sfizz_create_memory_file_source();
    sfizz_set_receive_callback(engine.client, &storeReply);
    sfizz_set_sample_rate(engine.synth, sampleRate);
    sfizz_set_samples_per_block(engine.synth, blockSize);
}

EMSCRIPTEN_KEEPALIVE void engine_add_file(const char* path, const uint8_t* data, size_t size)
{
    sfizz_add_memory_file(engine.files, path, data, size);
}

EMSCRIPTEN_KEEPALIVE void engine_remove_file(const char* path)
{
    sfizz_remove_memory_file(engine.files, path);
}

EMSCRIPTEN_KEEPALIVE bool engine_load(const char* path)
{
    return sfizz_load_file_from_source(engine.synth, path, engine.files);
}

/**
 * List the files that the last load did not find, one per line.
 */
EMSCRIPTEN_KEEPALIVE const char* engine_missing_files()
{
    return queryList("/num_missing_files", "/missing_file");
}

/**
 * List the opcodes of the last load that sfizz does not know, one per line.
 */
EMSCRIPTEN_KEEPALIVE const char* engine_unknown_opcodes()
{
    return queryList("/num_unknown_opcodes", "/unknown_opcode");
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

/**
 * Count the regions that can play. sfizz also counts the ones whose sample is missing.
 */
EMSCRIPTEN_KEEPALIVE int engine_num_regions()
{
    int playable = 0;
    const int count = queryCount("/num_regions");
    for (int i = 0; i < count; ++i) {
        const std::string path = "/region" + std::to_string(i) + "/enabled";
        if (engine_query(path.c_str())[0] == 'T')
            ++playable;
    }

    return playable;
}

EMSCRIPTEN_KEEPALIVE int engine_num_voices() { return sfizz_get_num_active_voices(engine.synth); }
EMSCRIPTEN_KEEPALIVE void engine_note_on(int note, float velocity) { sfizz_send_hd_note_on(engine.synth, 0, note, velocity); }
EMSCRIPTEN_KEEPALIVE void engine_note_off(int note, float velocity) { sfizz_send_hd_note_off(engine.synth, 0, note, velocity); }
EMSCRIPTEN_KEEPALIVE void engine_cc(int cc, float value) { sfizz_send_hdcc(engine.synth, 0, cc, value); }
EMSCRIPTEN_KEEPALIVE void engine_pitch_wheel(float value) { sfizz_send_hd_pitch_wheel(engine.synth, 0, value); }
EMSCRIPTEN_KEEPALIVE void engine_aftertouch(float value) { sfizz_send_hd_channel_aftertouch(engine.synth, 0, value); }
EMSCRIPTEN_KEEPALIVE void engine_poly_aftertouch(int note, float value) { sfizz_send_hd_poly_aftertouch(engine.synth, 0, note, value); }

EMSCRIPTEN_KEEPALIVE const float* engine_output(int channel) { return engine.output[channel].data(); }

EMSCRIPTEN_KEEPALIVE void engine_render()
{
    float* channels[] { engine.output[0].data(), engine.output[1].data() };
    sfizz_render_block(engine.synth, channels, 2, blockSize);
}

}
