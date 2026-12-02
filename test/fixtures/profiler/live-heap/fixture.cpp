#include <windows.h>
#include <cstdio>

namespace {
__declspec(noinline) void* AllocateBlock(HANDLE heap, SIZE_T bytes) {
    auto* block = static_cast<volatile unsigned char*>(HeapAlloc(heap, 0, bytes));
    if (block != nullptr) block[bytes - 1] = 42;
    return const_cast<unsigned char*>(block);
}

__declspec(noinline) bool ExerciseHeap(HANDLE heap) {
    void* blocks[16]{};
    for (SIZE_T i = 0; i < ARRAYSIZE(blocks); ++i) {
        blocks[i] = AllocateBlock(heap, 1024 + 16 * i);
        if (blocks[i] == nullptr) return false;
    }
    Sleep(2);
    for (auto* block : blocks) {
        if (!HeapFree(heap, 0, block)) return false;
    }
    return true;
}
}

int main() {
    const auto deadline = GetTickCount64() + 60000;
    auto* heap = HeapCreate(0, 0, 0);
    if (heap == nullptr) return 1;
    std::printf("ready\n");
    std::fflush(stdout);
    while (GetTickCount64() < deadline) {
        if (!ExerciseHeap(heap)) return 2;
        Sleep(8);
    }
    return HeapDestroy(heap) ? 0 : 3;
}
