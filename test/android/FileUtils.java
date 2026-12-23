package android.os;

import java.io.FileOutputStream;
import java.io.IOException;

// Desktop test only. Replace the native sync hook, keep Android's AtomicFile implementation.
public final class FileUtils {
    public static boolean sync(FileOutputStream out) {
        try {
            out.getFD().sync();
            return true;
        } catch (IOException e) {
            return false;
        }
    }
}
