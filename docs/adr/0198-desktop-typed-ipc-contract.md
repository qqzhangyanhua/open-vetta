# ADR-0198: 桌面端 IPC 改用类型化合同，按模块逐个迁移

- 状态：已采纳
- 日期：2026-12-31
- 范围：`apps/desktop`（`shared`、`preload/apis`、`main/ipc`）

## 背景

桌面端一条 IPC 的约定散在三处，全靠人工对齐：channel 名在 preload 和 main 各写一遍字符串；渲染端实参由 `preload/api-types` 声明，返回值由 main handler 的实现决定；注销则在 register 函数末尾逐条手写 `ipcMain.removeHandler("...")`。部分模块已把 channel 名收进 `src/shared/<领域>-ipc.ts` 常量表，但常量只是 `string`，约束不了参数和返回值；Electron 的 `ipcRenderer.invoke` / `ipcMain.handle` 又是 `any` 签名，写错 channel、漏传参数、返回值形状漂移都能编译通过。

以能力模块（`abilities`）为例，迁移前 `main/ipc/abilities.ts` 与 `preload/apis/abilities.ts` 共有 55 处 `"vetta:abilities:*"` 字面量（main 36、preload 19）和 17 处手写 `removeHandler`。漏写或写错一条注销不会有任何提示，要等再次注册时才抛 `Attempted to register a second handler`。`main/ipc` 下其余 58 个文件还有 239 处手写 `removeHandler`。

## 决策

1. **合同放在 shared，channel 仍是字符串**：`src/shared/ipc-contract.ts` 提供 `invokeChannel<Args, Result>(name)` 和 `eventChannel<Args>(name)`，返回带品牌的 `string`，类型上携带渲染端实参元组和返回值；推送通道携带载荷实参元组，`[]` 表示不带载荷。每个领域在 `src/shared/<领域>-ipc.ts` 用一张 `<领域>_CHANNELS` 表声明全部通道，channel 名只写这一次。运行时仍是原来的字符串，channel 名、载荷形状和返回值都不变，渲染端调用方、插件和远程控制不受影响。
2. **两端只通过助手收发**：
   - preload 用 `preload/apis/helper.ts` 的 `invokeIpc(ipc, CH.X, ...args)` 和 `onIpc(ipc, CH.Y, handler)`，实参与返回值从合同推导。
   - main 用 `main/ipc/typed-ipc.ts` 的 `handleIpc(CH.X, handler)`。handler 的返回值必须满足合同；实参个数与合同一致，类型一律是 `unknown`，仍由 IPC 层显式校验，不信任渲染端。`handleIpc` 返回注销函数，register 函数用 `composeDisposers(...)` 合成后整体返回，不再手写 `removeHandler`。
   - main → renderer 推送用 `src/shared/ipc-contract.ts` 的 `sendIpc(target, CH.Y, ...args)`。它只依赖 `send` 的结构形状、不依赖 electron，所以业务模块里的广播也能用，不必反向 import `main/ipc/*`。
3. **按模块逐个迁移，能力模块是第一个**：一次迁完一个模块，合同表、preload 和 main 一起改；迁完后该模块不再有 channel 字面量和手写 `removeHandler`。迁移前先补 preload 与 main 联调的特征测试，迁移后测试不改也照样通过。
4. **新旧写法会并存一段时间**：未迁移模块继续用 `ipc.invoke(CONST)`、`onIpcEvent` / `onIpcVoidEvent` 和手写 `removeHandler`，不做批量改写。合同 channel 在运行时就是原字符串，未迁移代码照样能把它当 `string` 用。`IpcTeardown` 的字段结构保持不变。
5. **新增 IPC 一律用合同**：新 channel，包括在未迁移模块里新加的 channel，都在 `src/shared/<领域>-ipc.ts` 用 `invokeChannel` / `eventChannel` 声明，并经 `handleIpc`、`invokeIpc`、`onIpc`、`sendIpc` 收发；不再新增裸字符串 channel 和手写 `removeHandler`。所在模块其余 channel 的迁移另行提交。

## 备选方案

- **按字面量建一张全局签名表（`interface IpcMap { "vetta:x": ... }`）**：所有模块挤在一张表里，越长越难维护；调用点仍写字面量，查找引用不如常量表方便。
- **channel 声明为描述对象（`{ name, args, result }`）而不是字符串**：类型更直观，但现有的 `ipc.invoke(CONST)`、`webContents.send(CONST)` 都得改成取 `.name`，新旧写法无法并存，只能全量一次迁完。
- **在边界用 zod schema 同时产出类型和运行时校验**：zod 已是桌面端依赖，但这要把现有手写校验器连同错误文案改写成 schema，渲染端看到的报错会变；渲染端 API 类型也要改由 schema 推导，和 `preload/api-types` 成了两个真相源。合同本身不限定校验方式，handler 实参是 `unknown`，需要时模块内照样可以用 zod 校验。
- **从 schema 代码生成 preload 和 main 两端**：多一个生成步骤和一批产物，排查成本高；当前痛点是三处手工对齐，类型推导已经能解决。
- **register 函数改为接收注册器对象，由注册器统一回收**：要同时改 `IpcTeardown` 和所有调用方；返回注销函数再用 `composeDisposers` 合成，与现有 `teardownX: registerX()` 的形态直接兼容。

## 后果

- 迁移完的模块，channel 名只在合同表里出现一次。能力模块的字面量从 55 处降到合同表里的 19 处，手写 `removeHandler` 从 17 处降到 0。
- 合同之外的 channel、错误的实参、错误的 handler 返回值和推送载荷都会在 `tsc` 阶段报错，`main/ipc/typed-ipc.test.ts` 用 `@ts-expect-error` 和 `expectTypeOf` 锁住这些约束。
- channel 在运行时仍是普通字符串，绕过助手直接 `ipc.invoke(CH.X)` 或 `webContents.send(CH.Y, ...)` 依旧能编译，但没有类型约束。并存期间靠评审把关，暂未加 lint 守卫。
- 合同不检查每个 invoke channel 都注册了 handler。能力模块靠特征测试里的通道清单兜底，其他模块迁移时也要补同类测试。
- 品牌类型的悬停提示里看不到 channel 的字面量名，需要跳到合同表查看。
- `onIpcEvent` / `onIpcVoidEvent`、`subscribeById` / `attachById` 暂时留给未迁移模块；全部迁完后可以收敛到 `onIpc`，按 id 分发的多参事件也能用实参元组表达。
