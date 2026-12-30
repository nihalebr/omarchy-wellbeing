# Builds the test-only QML engine host. See main.cpp for why the tests cannot
# use the stock `qml` tool.
cmake_minimum_required(VERSION 3.21)
project(tear-wellbeing-host LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(Qt6 REQUIRED COMPONENTS Gui Qml)
qt_standard_project_setup()
add_executable(tear-wellbeing-host main.cpp)
target_link_libraries(tear-wellbeing-host PRIVATE Qt6::Gui Qt6::Qml)
