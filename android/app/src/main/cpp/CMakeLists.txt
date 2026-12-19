cmake_minimum_required(VERSION 3.22.1)
project(snichat_byedpi C)

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS ON)

add_library(snichat_byedpi SHARED
    byedpi/packets.c
    byedpi/main.c
    byedpi/conev.c
    byedpi/proxy.c
    byedpi/desync.c
    byedpi/mpool.c
    byedpi/extend.c
    byedpi_jni.c
)

target_include_directories(snichat_byedpi PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/byedpi
)

target_compile_definitions(snichat_byedpi PRIVATE ANDROID_APP=1)
target_compile_options(snichat_byedpi PRIVATE
    -Wall -Wextra -Wno-unused-parameter -Wno-unused-function
    -Wno-unused-variable -Wno-sign-compare
)
target_link_options(snichat_byedpi PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,-z,common-page-size=16384"
)

find_library(android-log-lib log)
target_link_libraries(snichat_byedpi PRIVATE ${android-log-lib})
