const std = @import("std");
const mufiz = @import("lib.zig");
const output = @import("output.zig");

const allocator = std.heap.wasm_allocator;

export fn repl_init(full_stdlib: bool) u32 {
    mufiz.system.global_io = std.Io.Threaded.global_single_threaded.io();
    mufiz.init(.{}) catch return 1;
    if (full_stdlib) {
        mufiz.stdlib.initializeStdlib() catch return 1;
        mufiz.stdlib.registerWithVM();
    }
    mufiz.vm.setReplMode(true);
    return 0;
}

export fn repl_alloc(length: usize) ?[*]u8 {
    const source = allocator.allocSentinel(u8, length, 0) catch return null;
    return source.ptr;
}

export fn repl_eval(pointer: [*]u8, length: usize) u32 {
    const source = pointer[0..length :0];
    defer {
        mufiz.vm.vm.source_code = "";
        allocator.free(source);
    }

    const io = mufiz.system.global_io;
    const file = std.Io.Dir.cwd().createFile(io, "log.txt", .{ .truncate = false }) catch return 3;
    defer file.close(io);
    var writer = file.writer(io, &.{});
    const end = file.length(io) catch return 3;
    writer.seekTo(end) catch return 3;
    output.writer = &writer.interface;
    output.write_failed = false;
    defer output.writer = null;

    mufiz.vm.setSourceFile("<repl>");
    const result = mufiz.interpret(source);
    writer.interface.flush() catch return 3;
    return if (output.write_failed) 3 else result;
}
