/*
 * cases.h: reads the test cases lines.py and gen/ print. A line is: name,
 * 1 or 0, public key, message ("-" when empty) and signature, in hex.
 * Anything else ends the program: a case is never skipped.
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef PQ_CASES_H
#define PQ_CASES_H

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define PK_LEN 1312
#define SIG_LEN 2420
#define MSG_MAX 16384

struct kase
{
  char name[96];
  int valid;
  size_t msglen;
  uint8_t pk[PK_LEN], sig[SIG_LEN], msg[MSG_MAX];
};

static void die(const char *what, const char *name)
{
  fprintf(stderr, "FAIL %s: %s\n", name, what);
  exit(1);
}

static int nibble(int c)
{
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

/* Decodes hex into out[0..max) and returns the number of bytes. */
static size_t unhex(uint8_t *out, size_t max, const char *hex, const char *name)
{
  size_t i, n = strlen(hex);
  if (n % 2 != 0 || n / 2 > max) die("bad length of a hex field", name);
  for (i = 0; i < n; i += 2)
  {
    int hi = nibble(hex[i]), lo = nibble(hex[i + 1]);
    if (hi < 0 || lo < 0) die("not hex", name);
    out[i / 2] = (uint8_t)(16 * hi + lo);
  }
  return n / 2;
}

/* The next case of f, or 0 at its end. */
static int next_case(FILE *f, struct kase *k)
{
  static char line[2 * (PK_LEN + SIG_LEN + MSG_MAX) + 256];
  char *field[5], *p = line;
  int i;
  if (fgets(line, sizeof(line), f) == NULL) return 0;
  p[strcspn(p, "\n")] = 0;
  for (i = 0; i < 5; i++)
  {
    field[i] = p;
    p = strchr(p, ' ');
    if ((p == NULL) != (i == 4)) die("not five fields", field[0]);
    if (p != NULL) *p++ = 0;
  }
  if (strlen(field[0]) >= sizeof(k->name)) die("name too long", field[0]);
  strcpy(k->name, field[0]);
  if (strcmp(field[1], "0") != 0 && strcmp(field[1], "1") != 0)
    die("neither 0 nor 1", k->name);
  k->valid = field[1][0] == '1';
  if (unhex(k->pk, PK_LEN, field[2], k->name) != PK_LEN) die("short key", k->name);
  k->msglen = strcmp(field[3], "-") == 0 ? 0 : unhex(k->msg, MSG_MAX, field[3], k->name);
  if (unhex(k->sig, SIG_LEN, field[4], k->name) != SIG_LEN)
    die("short signature", k->name);
  return 1;
}

static const char *const path_name[4] = {"auto", "portable", "x86_64", "aarch64"};

#endif /* PQ_CASES_H */
