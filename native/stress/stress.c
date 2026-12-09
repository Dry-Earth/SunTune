// SPDX-License-Identifier: Apache-2.0
/*
 * SunTune CPU stress worker.
 *
 * Loads every requested CPU with either an integer xorshift loop or a
 * floating-point multiply-add loop.  The binary is intentionally tiny and
 * has no Android dependencies beyond libc/pthread so it can be shipped in a
 * Magisk/KernelSU module.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define MAX_CPUS 256

static atomic_int stop_flag;

struct worker {
	int cpu;
	int fp;
	unsigned long long iters;
	double sink;
};

static void pin_to_cpu(int cpu)
{
	cpu_set_t set;

	CPU_ZERO(&set);
	CPU_SET(cpu, &set);
	if (sched_setaffinity(0, sizeof(set), &set) != 0)
		fprintf(stderr, "warn: cannot pin to cpu%d: %s\n", cpu,
			strerror(errno));
}

static void *worker_main(void *arg)
{
	struct worker *w = arg;
	unsigned long long n = 0;
	double x = 1.0 + (double)w->cpu * 0.001;
	unsigned long v = (unsigned long)w->cpu + 1;

	pin_to_cpu(w->cpu);

	while (!atomic_load_explicit(&stop_flag, memory_order_relaxed)) {
		if (w->fp) {
			for (int i = 0; i < 100000; i++) {
				x = x * 1.0000001 + 0.0000001;
				if (x > 1.0e30)
					x = 1.0;
			}
			n += 100000;
		} else {
			for (int i = 0; i < 200000; i++) {
				v ^= v << 13;
				v ^= v >> 17;
				v ^= v << 5;
			}
			x += (double)(v & 1u);
			n += 200000;
		}
	}

	w->iters = n;
	w->sink = x;
	return NULL;
}

static void on_signal(int sig)
{
	(void)sig;
	atomic_store_explicit(&stop_flag, 1, memory_order_relaxed);
}

static int parse_cpu_list(const char *text, int *cpus, int max)
{
	int count = 0;
	const char *p = text;

	while (*p && count < max) {
		char *end = NULL;
		long start = strtol(p, &end, 10);

		if (end == p)
			break;
		p = end;
		long stop = start;
		if (*p == '-') {
			p++;
			stop = strtol(p, &end, 10);
			if (end == p)
				break;
			p = end;
		}
		if (start < 0 || stop < start || stop >= 1024)
			return -1;
		for (long cpu = start; cpu <= stop && count < max; cpu++)
			cpus[count++] = (int)cpu;
		if (*p == ',')
			p++;
		else if (*p)
			break;
	}
	return count;
}

static int online_cpus(void)
{
	long n = sysconf(_SC_NPROCESSORS_ONLN);

	return n > 0 && n <= MAX_CPUS ? (int)n : 1;
}

static void usage(const char *argv0)
{
	fprintf(stderr,
		"Usage: %s [--seconds N] [--cpu N] [--cpus 0-5,6-7] [--type int|fp]\n",
		argv0);
}

int main(int argc, char **argv)
{
	int cpus[MAX_CPUS];
	int ncpus = 0;
	int seconds = 30;
	int workers = 0;
	int fp = 0;
	const char *cpu_list = NULL;

	for (int i = 1; i < argc; i++) {
		if (strcmp(argv[i], "--seconds") == 0 && i + 1 < argc) {
			seconds = atoi(argv[++i]);
		} else if (strcmp(argv[i], "--cpu") == 0 && i + 1 < argc) {
			workers = atoi(argv[++i]);
		} else if (strcmp(argv[i], "--cpus") == 0 && i + 1 < argc) {
			cpu_list = argv[++i];
		} else if (strcmp(argv[i], "--type") == 0 && i + 1 < argc) {
			const char *type = argv[++i];

			if (strcmp(type, "fp") == 0 || strcmp(type, "float") == 0)
				fp = 1;
			else if (strcmp(type, "int") == 0)
				fp = 0;
			else {
				usage(argv[0]);
				return 2;
			}
		} else if (strcmp(argv[i], "--help") == 0 ||
			   strcmp(argv[i], "-h") == 0) {
			usage(argv[0]);
			return 0;
		} else {
			usage(argv[0]);
			return 2;
		}
	}

	if (seconds <= 0 || seconds > 3600) {
		fprintf(stderr, "invalid seconds: %d\n", seconds);
		return 2;
	}

	if (cpu_list) {
		ncpus = parse_cpu_list(cpu_list, cpus, MAX_CPUS);
		if (ncpus <= 0) {
			fprintf(stderr, "invalid --cpus: %s\n", cpu_list);
			return 2;
		}
	} else {
		ncpus = online_cpus();
		for (int i = 0; i < ncpus; i++)
			cpus[i] = i;
	}

	if (workers <= 0 || workers > ncpus)
		workers = ncpus;

	printf("suntune-stress: workers=%d seconds=%d type=%s\n",
	       workers, seconds, fp ? "fp" : "int");
	fflush(stdout);

	atomic_store(&stop_flag, 0);
	signal(SIGINT, on_signal);
	signal(SIGTERM, on_signal);

	pthread_t threads[MAX_CPUS];
	struct worker args[MAX_CPUS];

	for (int i = 0; i < workers; i++) {
		args[i].cpu = cpus[i];
		args[i].fp = fp;
		args[i].iters = 0;
		args[i].sink = 0;
		if (pthread_create(&threads[i], NULL, worker_main, &args[i]) != 0) {
			fprintf(stderr, "pthread_create failed for cpu%d: %s\n",
				cpus[i], strerror(errno));
			atomic_store(&stop_flag, 1);
			workers = i;
			break;
		}
	}

	struct timespec ts = { .tv_sec = 0, .tv_nsec = 100000000 };
	for (int elapsed = 0; elapsed < seconds * 10; elapsed++) {
		if (atomic_load(&stop_flag))
			break;
		nanosleep(&ts, NULL);
	}
	atomic_store(&stop_flag, 1);

	unsigned long long total = 0;
	for (int i = 0; i < workers; i++) {
		pthread_join(threads[i], NULL);
		total += args[i].iters;
		printf("worker cpu=%d iters=%llu\n", args[i].cpu,
		       args[i].iters);
	}
	printf("total_iters=%llu\n", total);
	return 0;
}
