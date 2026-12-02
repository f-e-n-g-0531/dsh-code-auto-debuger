#include <chrono>
#include <iostream>
#include <thread>
#ifdef _WIN32
#include <windows.h>
#endif

__declspec(noinline) int Add(int left, int right)
{
    int sum = left + right; // BREAKPOINT: known locals left=20, right=22
    return sum;
}
__declspec(noinline) int Apply(int id)
{
    int result = id + 1; // CONDITIONAL_STOP: first id=7, then id=42
    return result;
}
__declspec(noinline) int NonTargetCall() { return Apply(7); }
__declspec(noinline) int TargetCall() { return Apply(42); }
int main()
{
#ifdef _WIN32
    std::cout << "Fixture PID=" << GetCurrentProcessId() << std::endl;
#endif
    std::cout << NonTargetCall() << std::endl;
    std::cout << TargetCall() << std::endl;
    for (int i = 0; i < 120; ++i)
    {
        std::cout << Add(20, 22) << std::endl;
        std::this_thread::sleep_for(std::chrono::milliseconds(500));
    }
}
