package com.hyperdrive.agent;

/** Test helper: a separate JVM that just waits, used as a stand-in "desktop app" parent process. */
public final class SleepingProcess {

    private SleepingProcess() {
    }

    public static void main(String[] args) throws InterruptedException {
        Thread.sleep(120_000);
    }

    /** Starts it with the current JVM and test classpath. */
    static Process start() throws java.io.IOException {
        String java = ProcessHandle.current().info().command().orElse("java");
        return new ProcessBuilder(java, "-cp", System.getProperty("java.class.path"), SleepingProcess.class.getName())
                .redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .start();
    }
}
