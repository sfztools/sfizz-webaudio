cmake_minimum_required(VERSION 3.19)
project(sfizz-webaudio LANGUAGES C CXX)

if(NOT EMSCRIPTEN)
    message(FATAL_ERROR "Configure this project with emcmake, see README.md")
endif()

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

include(cmake/CPM.cmake)

# Build against a local checkout with -DCPM_sfizz_SOURCE=/path/to/sfizz
CPMAddPackage(
    NAME sfizz
    GITHUB_REPOSITORY sfztools/sfizz
    GIT_TAG 24829b2ef4602df2dc841a524630095ed9ce5c8f
    EXCLUDE_FROM_ALL YES
    OPTIONS
        # Threads need the page to be cross-origin isolated, which neither
        # GitHub Pages nor the pages which embed the player can rely on
        "SFIZZ_THREADS OFF"
        "SFIZZ_SHARED OFF"
)

set(SITE_DIR "${CMAKE_BINARY_DIR}/site")

add_executable(sfizz_web src/engine.cpp)
target_compile_features(sfizz_web PRIVATE cxx_std_17)
# The internal target gives access to the parser, which finds the files to download
target_link_libraries(sfizz_web PRIVATE sfizz::internal)
target_link_options(sfizz_web PRIVATE
    --no-entry
    -sMODULARIZE
    -sEXPORT_ES6
    -sENVIRONMENT=web,worklet
    -sALLOW_MEMORY_GROWTH
    -sMAXIMUM_MEMORY=4GB
    -sINITIAL_MEMORY=64MB
    -sSTACK_SIZE=1MB
    -sFORCE_FILESYSTEM
    -sINCOMING_MODULE_JS_API=instantiateWasm,print,printErr
    "-sEXPORTED_FUNCTIONS=_malloc,_free"
    "-sEXPORTED_RUNTIME_METHODS=ccall,UTF8ToString,HEAPU8,HEAPF32"
)
set_target_properties(sfizz_web PROPERTIES
    OUTPUT_NAME sfizz
    RUNTIME_OUTPUT_DIRECTORY "${SITE_DIR}"
)

# Put the pages next to the engine, so that the folder can be served as it is
file(GLOB WEB_FILES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/web/*")
add_custom_target(site ALL
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different ${WEB_FILES} "${SITE_DIR}"
    DEPENDS sfizz_web
)
