#include <jni.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int ciadpi_main(int argc, char **argv);
void ciadpi_reset_state(void);
void ciadpi_request_stop(void);
void ciadpi_reset_listener(void);
bool ciadpi_is_stopping(void);

static pthread_t engine_thread;
static pthread_mutex_t engine_mutex = PTHREAD_MUTEX_INITIALIZER;
static bool engine_started = false;
static bool engine_stopped = false;
static int engine_port = 1080;

static void *engine_main(void *unused) {
    (void)unused;
    ciadpi_reset_state();
    char port[8];
    snprintf(port, sizeof(port), "%d", engine_port);

    char arg0[] = "snichat-ciadpi";
    char arg1[] = "--ip";
    char arg2[] = "127.0.0.1";
    char arg3[] = "--port";
    char arg5[] = "--no-udp";
    char arg6[] = "--disorder";
    char arg7[] = "1";
    char arg8[] = "--auto=torst";
    char arg9[] = "--tlsrec";
    char arg10[] = "1+s";
    char *argv[] = {
        arg0, arg1, arg2, arg3, port, arg5, arg6, arg7, arg8, arg9, arg10, NULL
    };

    ciadpi_main(11, argv);

    pthread_mutex_lock(&engine_mutex);
    engine_stopped = true;
    pthread_mutex_unlock(&engine_mutex);
    return NULL;
}

JNIEXPORT jboolean JNICALL
Java_com_messenger_cosmic_MainActivity_startByeDpiNative(
        JNIEnv *env, jclass clazz, jint port) {
    (void)env;
    (void)clazz;
    if (port < 1 || port > 65535) return JNI_FALSE;

    pthread_mutex_lock(&engine_mutex);
    int wait_attempts = 0;
    while (engine_started && !engine_stopped && ciadpi_is_stopping() && wait_attempts < 100) {
        pthread_mutex_unlock(&engine_mutex);
        usleep(50000);
        wait_attempts++;
        pthread_mutex_lock(&engine_mutex);
    }
    if (engine_started && !engine_stopped && ciadpi_is_stopping()) {
        pthread_mutex_unlock(&engine_mutex);
        return JNI_FALSE;
    }
    if (engine_started && !engine_stopped) {
        jboolean already_running = engine_port == port ? JNI_TRUE : JNI_FALSE;
        pthread_mutex_unlock(&engine_mutex);
        return already_running;
    }
    engine_started = false;
    engine_stopped = false;
    engine_port = port;
    ciadpi_reset_listener();
    engine_started = true;
    int result = pthread_create(&engine_thread, NULL, engine_main, NULL);
    if (result != 0) {
        engine_started = false;
        pthread_mutex_unlock(&engine_mutex);
        return JNI_FALSE;
    }
    pthread_detach(engine_thread);
    pthread_mutex_unlock(&engine_mutex);
    return JNI_TRUE;
}

JNIEXPORT void JNICALL
Java_com_messenger_cosmic_MainActivity_stopByeDpiNative(
        JNIEnv *env, jclass clazz) {
    (void)env;
    (void)clazz;
    pthread_mutex_lock(&engine_mutex);
    bool should_stop = engine_started && !engine_stopped;
    pthread_mutex_unlock(&engine_mutex);
    if (should_stop) {
        ciadpi_request_stop();
        for (int attempt = 0; attempt < 100; attempt++) {
            pthread_mutex_lock(&engine_mutex);
            bool stopped = engine_stopped;
            pthread_mutex_unlock(&engine_mutex);
            if (stopped) break;
            usleep(50000);
        }
    }
}
