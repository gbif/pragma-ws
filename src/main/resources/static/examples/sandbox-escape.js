// Shows the sandbox: Java classes are not reachable, so this fails with a runtime error.
const File = Java.type('java.io.File');
new File('/etc/passwd').exists();
