# The ML-DSA-44 verify library. GNU make 3.81 or later, a C99 compiler (gcc or clang).
#
#   make           build/libmldsa44verify.a
#   make test      every test: where src/ comes from, and all cases on every path this machine
#                  has, then again under ASan and UBSan. Needs cargo (the cases are signed by
#                  RustCrypto's ml-dsa), python3 and git. `make -j4 test` runs parts side by side.
#   make bench     timings as JSON (test/bench.c). Needs libsodium and cargo.
#   make clean
#
# On x86_64 only src/x86_64/ is compiled with $(NATIVE_FLAGS). The portable code and dispatch.c
# must not be: they run on machines without those instructions.
#
#   REQUIRE_NATIVE=1   fail the tests if this machine cannot run its native path
#   GEN=PROGRAM        use this build of test/gen instead of building it with cargo
CC ?= cc
AR ?= ar
PYTHON ?= python3
CARGO ?= cargo
CFLAGS ?= -O2
B ?= build
SAN = -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all
WARN = -std=c99 -pedantic -Wall -Wextra

ARCH := $(patsubst arm64,aarch64,$(shell $(CC) -dumpmachine | sed 's/-.*//'))
ifeq ($(ARCH),x86_64)
NATIVE_FLAGS = -mavx2 -mpopcnt -mbmi -mbmi2 -madx
endif
ifneq ($(filter $(ARCH),x86_64 aarch64),)
NATIVE_SRC := $(wildcard src/$(ARCH)/*.c src/$(ARCH)/*.S)
endif
NATIVE_OBJ := $(patsubst src/%,$(B)/%.o,$(NATIVE_SRC))
SRC_OBJ := $(B)/pqverify.c.o $(NATIVE_OBJ)
# Everything a file of src/ may include.
HEADERS := $(sort dispatch.h $(wildcard include/*.h) $(shell find src -type f))
LIB = $(B)/libmldsa44verify.a
LIB_OBJ = $(SRC_OBJ) $(B)/dispatch.o

# What the library is made from, and how. Where that is not what the last library in $(B) was made
# from (a file came or went, other flags), every object is made again: file times alone do not show
# it. The record is emptied first, so a build that is cut short is not taken for a finished one.
MADE_FROM := $(strip $(CC) $(CFLAGS) $(NATIVE_FLAGS) : $(HEADERS) : $(LIB_OBJ))
ifneq ($(MADE_FROM),$(strip $(shell cat $(B)/made-from.txt 2>/dev/null)))
STALE := FORCE$(shell mkdir -p $(B) && : >$(B)/made-from.txt)
endif

# The archive is made in an empty directory and then moved into place: `ar` keeps the members of an
# archive that is there already, so an object that is no longer built would stay in it.
lib: $(LIB)
$(LIB): $(LIB_OBJ) $(STALE)
	d=$$(mktemp -d $(B)/ar.XXXXXX) && $(AR) rcs $$d/lib.a $(LIB_OBJ) && mv -f $$d/lib.a $@ && rmdir $$d
	@printf '%s\n' '$(MADE_FROM)' >$(B)/made-from.txt

$(B)/pqverify.c.o: src/pqverify.c $(HEADERS) $(STALE)
	@mkdir -p $(@D)
	$(CC) $(WARN) $(CFLAGS) -fPIC -Iinclude -c $< -o $@
$(NATIVE_OBJ): $(B)/%.o: src/% $(HEADERS) $(STALE)
	@mkdir -p $(@D)
	$(CC) $(WARN) $(CFLAGS) $(NATIVE_FLAGS) -fPIC -Iinclude -c $< -o $@
$(B)/dispatch.o: dispatch.c $(HEADERS) $(STALE)
	@mkdir -p $(@D)
	$(CC) $(WARN) $(CFLAGS) -fPIC -Iinclude -c $< -o $@

# The same objects, with the test hook in dispatch.c.
HOOK = -DPQ_MLDSA44_TEST_HOOK
$(B)/hook.o: dispatch.c $(HEADERS) $(STALE)
	@mkdir -p $(@D)
	$(CC) $(WARN) $(CFLAGS) $(HOOK) -Iinclude -c $< -o $@
TEST_HEADERS = test/cases.h $(HEADERS)
$(B)/test_verify: test/test_verify.c $(TEST_HEADERS) $(LIB)
	$(CC) $(WARN) $(CFLAGS) $< $(LIB) -o $@
$(B)/test_verify_hook: test/test_verify.c $(TEST_HEADERS) $(SRC_OBJ) $(B)/hook.o
	$(CC) $(WARN) $(CFLAGS) $(HOOK) $< $(SRC_OBJ) $(B)/hook.o -o $@
$(B)/test_dispatch: test/test_dispatch.c $(TEST_HEADERS) $(SRC_OBJ) $(B)/hook.o
	$(CC) $(WARN) $(CFLAGS) $(HOOK) $< $(SRC_OBJ) $(B)/hook.o -o $@

# The cases. They are the same bytes on every machine, so the sanitizer build shares them.
CASES = build/cases
CHALLENGES = ../../../challenges
VECTORS = $(CASES)/cip.txt $(CASES)/wycheproof.txt $(CASES)/crafted.txt $(CASES)/acvp.txt
$(CASES)/cip.txt: ../vectors/cip-0206.json test/lines.py
	@mkdir -p $(@D)
	$(PYTHON) -I test/lines.py cip $< >$@.part && mv $@.part $@
$(CASES)/wycheproof.txt: $(CHALLENGES)/mldsa44-verify/vectors/official.json test/lines.py
	@mkdir -p $(@D)
	$(PYTHON) -I test/lines.py official $< >$@.part && mv $@.part $@
$(CASES)/crafted.txt: $(CHALLENGES)/mldsa44-verify/vectors/crafted.json test/lines.py
	@mkdir -p $(@D)
	$(PYTHON) -I test/lines.py official $< >$@.part && mv $@.part $@
$(CASES)/acvp.txt: $(CHALLENGES)/plutus-ml-dsa-44/vectors/official.json test/lines.py
	@mkdir -p $(@D)
	$(PYTHON) -I test/lines.py official $< >$@.part && mv $@.part $@
ifndef GEN
GEN = build/gen/release/gen
$(GEN): test/gen/Cargo.toml test/gen/Cargo.lock test/gen/src/main.rs
	cd test/gen && $(CARGO) build --release --locked --target-dir "$(CURDIR)/build/gen"
	touch $@
endif
$(CASES)/differential.txt $(CASES)/bench.txt: $(CASES)/%.txt: $(GEN)
	@mkdir -p $(@D)
	$(GEN) $* >$@.part && mv $@.part $@
# Whose every message byte is changed in turn: each length up to past the third edge of a
# SHAKE256 block (69, 205 and 341 bytes), and three long ones.
$(CASES)/bytes.txt: $(CASES)/differential.txt
	grep -E '^len([0-9]|[0-9][0-9]|[12][0-9][0-9]|3[0-4][0-9]|1024|4096|16384)\.valid ' $< >$@.part
	mv $@.part $@
cases: $(VECTORS) $(CASES)/differential.txt $(CASES)/bytes.txt

ifdef REQUIRE_NATIVE
NEED = --require-native
endif
PARTS = 0 1 2 3
test: test-source test-plain test-asan
test-source:
	./check.sh
test-plain: test-archive test-dispatch test-answers $(PARTS:%=test-bytes-%)
# The library holds the objects just built and no other, and each entry point once.
NM ?= nm
test-archive: $(LIB)
	$(PYTHON) -I test/check_archive.py '$(AR)' '$(NM)' $(ARCH) $(LIB) $(LIB_OBJ)
test-dispatch: $(B)/test_dispatch $(CASES)/cip.txt
	$(B)/test_dispatch $(CASES)/cip.txt
test-answers: $(B)/test_verify $(VECTORS) $(CASES)/differential.txt
	$(B)/test_verify $(NEED) $(VECTORS) $(CASES)/differential.txt
$(PARTS:%=test-bytes-%): test-bytes-%: $(B)/test_verify $(CASES)/bytes.txt
	$(B)/test_verify $(NEED) --bytes $*/4 $(CASES)/bytes.txt
# The sanitizers check the C. The assembly, which they do not see, is held by the guard pages of
# test_verify.c, as in every build.
test-asan: cases
	$(MAKE) B=build/asan CFLAGS="$(SAN)" test-archive test-dispatch test-answers

# For an x86_64 machine that lacks only ADX, such as an emulated one. The native path may run there
# only if no object has an instruction of ADX, which is looked at first.
OBJDUMP ?= objdump
HOOKED = $(B)/test_verify_hook --require-native --assume-adx
test-no-adx: test-no-adx-answers $(PARTS:%=test-no-adx-bytes-%)
no-adx-code: $(SRC_OBJ)
	$(OBJDUMP) -d --no-show-raw-insn $(SRC_OBJ) >$(B)/disassembly.txt
	grep -q '%ymm' $(B)/disassembly.txt
	! grep -E 'adcx|adox' $(B)/disassembly.txt
test-no-adx-answers: no-adx-code $(B)/test_verify_hook $(VECTORS) $(CASES)/differential.txt
	$(HOOKED) $(VECTORS) $(CASES)/differential.txt
$(PARTS:%=test-no-adx-bytes-%): test-no-adx-bytes-%: no-adx-code $(B)/test_verify_hook $(CASES)/bytes.txt
	$(HOOKED) --bytes $*/4 $(CASES)/bytes.txt

SODIUM_CFLAGS ?= $(shell pkg-config --cflags libsodium 2>/dev/null)
SODIUM_LIBS ?= $(or $(shell pkg-config --libs libsodium 2>/dev/null),-lsodium)
$(B)/bench: test/bench.c $(TEST_HEADERS) $(LIB)
	$(CC) $(WARN) $(CFLAGS) $(SODIUM_CFLAGS) $< $(LIB) $(SODIUM_LIBS) -o $@
# Only the JSON goes to stdout: what make and cargo print goes to stderr.
bench:
	@$(MAKE) $(B)/bench $(CASES)/bench.txt 1>&2
	@$(B)/bench $(CASES)/bench.txt

clean:
	rm -rf build

.DELETE_ON_ERROR:
.PHONY: FORCE lib test test-source test-plain test-archive test-dispatch test-answers test-asan cases bench clean \
	test-no-adx no-adx-code test-no-adx-answers $(PARTS:%=test-bytes-%) $(PARTS:%=test-no-adx-bytes-%)
