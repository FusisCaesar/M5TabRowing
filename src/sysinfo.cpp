#include "sysinfo.h"

#include <Arduino.h>
#include <esp_heap_caps.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

namespace sysinfo {

namespace {

constexpr uint32_t PERIOD_MS = 1000;

Info info;
uint32_t lastMs = 0;
bool haveBase = false;
// FreeRTOS counts how long each core's idle task ran, in microseconds of esp_timer (32 bits, wraps after
// about 71 minutes; the differences below stay right across a wrap).
uint32_t idleBase[CORES] = {0, 0};
uint32_t wallBase = 0;

}  // namespace

void update() {
    uint32_t nowMs = millis();
    if (haveBase && nowMs - lastMs < PERIOD_MS) return;

    uint32_t wall = (uint32_t)esp_timer_get_time();
    uint32_t idle[CORES];
    for (int k = 0; k < CORES; k++) idle[k] = (uint32_t)ulTaskGetIdleRunTimeCounterForCore(k);

    if (haveBase) {
        uint32_t dWall = wall - wallBase;
        if (dWall > 0) {
            for (int k = 0; k < CORES; k++) {
                float idlePct = 100.0f * (float)(uint32_t)(idle[k] - idleBase[k]) / (float)dWall;
                info.cpuPct[k] = fminf(100.0f, fmaxf(0.0f, 100.0f - idlePct));
            }
        }
    }
    for (int k = 0; k < CORES; k++) idleBase[k] = idle[k];
    wallBase = wall;
    haveBase = true;
    lastMs = nowMs;

    info.cpuMhz = (int)getCpuFrequencyMhz();
    info.heapFree = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    info.heapTotal = (uint32_t)heap_caps_get_total_size(MALLOC_CAP_INTERNAL);
    info.heapLargest = (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
    info.heapLowest = (uint32_t)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
    info.psramFree = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    info.psramTotal = (uint32_t)heap_caps_get_total_size(MALLOC_CAP_SPIRAM);
    info.uptimeS = (uint32_t)(esp_timer_get_time() / 1000000);
}

Info get() { return info; }

}  // namespace sysinfo
