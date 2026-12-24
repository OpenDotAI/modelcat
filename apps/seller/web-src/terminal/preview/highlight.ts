export type TokenKind =
    | 'tok-kw'
    | 'tok-type'
    | 'tok-str'
    | 'tok-num'
    | 'tok-cmt'
    | 'tok-fn'
    | 'tok-op'
    | 'tok-prop'
    | 'tok-attr'
    | 'tok-tag'
    | 'tok-meta'
    | 'tok-diff-add'
    | 'tok-diff-del'
    | 'tok-diff-hdr';

export interface CodeLanguageSpec {
    id: string;
    label: string;
    grammar: GrammarKind;
}

type GrammarKind =
    | 'go'
    | 'rust'
    | 'ts'
    | 'python'
    | 'java'
    | 'kotlin'
    | 'swift'
    | 'objc'
    | 'cpp'
    | 'csharp'
    | 'ruby'
    | 'php'
    | 'shell'
    | 'dockerfile'
    | 'sql'
    | 'json'
    | 'yaml'
    | 'toml'
    | 'ini'
    | 'markup'
    | 'css'
    | 'markdown'
    | 'diff'
    | 'makefile'
    | 'proto'
    | 'graphql'
    | 'hcl';

interface Token {
    kind: TokenKind | null;
    text: string;
}

interface MultiLineState {
    mode: 'none' | 'block_comment' | 'xml_comment' | 'triple_dq' | 'triple_sq' | 'backtick' | 'rust_raw';
    depth: number;
    hashes: number;
}

export const MAX_HIGHLIGHT_BYTES = 300 * 1024;
export const MAX_HIGHLIGHT_LINES = 6000;

const LANG_SPECS: Record<GrammarKind, CodeLanguageSpec> = {
    go: { id: 'go', label: 'Go', grammar: 'go' },
    rust: { id: 'rust', label: 'Rust', grammar: 'rust' },
    ts: { id: 'typescript', label: 'TypeScript', grammar: 'ts' },
    python: { id: 'python', label: 'Python', grammar: 'python' },
    java: { id: 'java', label: 'Java', grammar: 'java' },
    kotlin: { id: 'kotlin', label: 'Kotlin', grammar: 'kotlin' },
    swift: { id: 'swift', label: 'Swift', grammar: 'swift' },
    objc: { id: 'objc', label: 'Objective-C', grammar: 'objc' },
    cpp: { id: 'cpp', label: 'C/C++', grammar: 'cpp' },
    csharp: { id: 'csharp', label: 'C#', grammar: 'csharp' },
    ruby: { id: 'ruby', label: 'Ruby', grammar: 'ruby' },
    php: { id: 'php', label: 'PHP', grammar: 'php' },
    shell: { id: 'shell', label: 'Shell', grammar: 'shell' },
    dockerfile: { id: 'dockerfile', label: 'Dockerfile', grammar: 'dockerfile' },
    sql: { id: 'sql', label: 'SQL', grammar: 'sql' },
    json: { id: 'json', label: 'JSON', grammar: 'json' },
    yaml: { id: 'yaml', label: 'YAML', grammar: 'yaml' },
    toml: { id: 'toml', label: 'TOML', grammar: 'toml' },
    ini: { id: 'ini', label: 'INI', grammar: 'ini' },
    markup: { id: 'html', label: 'HTML/XML', grammar: 'markup' },
    css: { id: 'css', label: 'CSS', grammar: 'css' },
    markdown: { id: 'markdown', label: 'Markdown', grammar: 'markdown' },
    diff: { id: 'diff', label: 'Diff', grammar: 'diff' },
    makefile: { id: 'makefile', label: 'Makefile', grammar: 'makefile' },
    proto: { id: 'proto', label: 'Protobuf', grammar: 'proto' },
    graphql: { id: 'graphql', label: 'GraphQL', grammar: 'graphql' },
    hcl: { id: 'hcl', label: 'HCL', grammar: 'hcl' },
};

const EXT_TO_SPEC: Record<string, CodeLanguageSpec> = {
    go: LANG_SPECS.go,
    rs: LANG_SPECS.rust,
    ts: { id: 'typescript', label: 'TypeScript', grammar: 'ts' },
    tsx: { id: 'tsx', label: 'TSX', grammar: 'ts' },
    mts: { id: 'typescript', label: 'TypeScript', grammar: 'ts' },
    cts: { id: 'typescript', label: 'TypeScript', grammar: 'ts' },
    js: { id: 'javascript', label: 'JavaScript', grammar: 'ts' },
    jsx: { id: 'jsx', label: 'JSX', grammar: 'ts' },
    mjs: { id: 'javascript', label: 'JavaScript', grammar: 'ts' },
    cjs: { id: 'javascript', label: 'JavaScript', grammar: 'ts' },
    py: LANG_SPECS.python,
    pyi: LANG_SPECS.python,
    java: LANG_SPECS.java,
    kt: LANG_SPECS.kotlin,
    kts: LANG_SPECS.kotlin,
    swift: LANG_SPECS.swift,
    m: LANG_SPECS.objc,
    mm: { id: 'objc++', label: 'Objective-C++', grammar: 'objc' },
    c: { id: 'c', label: 'C', grammar: 'cpp' },
    h: { id: 'c', label: 'C/C++', grammar: 'cpp' },
    cc: { id: 'cpp', label: 'C++', grammar: 'cpp' },
    cpp: { id: 'cpp', label: 'C++', grammar: 'cpp' },
    cxx: { id: 'cpp', label: 'C++', grammar: 'cpp' },
    hpp: { id: 'cpp', label: 'C++', grammar: 'cpp' },
    hh: { id: 'cpp', label: 'C++', grammar: 'cpp' },
    cs: LANG_SPECS.csharp,
    rb: LANG_SPECS.ruby,
    php: LANG_SPECS.php,
    sh: { id: 'shell', label: 'Shell', grammar: 'shell' },
    bash: { id: 'bash', label: 'Bash', grammar: 'shell' },
    zsh: { id: 'zsh', label: 'Zsh', grammar: 'shell' },
    fish: { id: 'fish', label: 'Fish', grammar: 'shell' },
    sql: LANG_SPECS.sql,
    json: { id: 'json', label: 'JSON', grammar: 'json' },
    jsonc: { id: 'jsonc', label: 'JSONC', grammar: 'json' },
    jsonl: { id: 'jsonl', label: 'JSONL', grammar: 'json' },
    yml: LANG_SPECS.yaml,
    yaml: LANG_SPECS.yaml,
    toml: LANG_SPECS.toml,
    ini: LANG_SPECS.ini,
    env: { id: 'env', label: 'Env', grammar: 'ini' },
    conf: { id: 'conf', label: 'Conf', grammar: 'ini' },
    cfg: { id: 'cfg', label: 'Config', grammar: 'ini' },
    properties: { id: 'properties', label: 'Properties', grammar: 'ini' },
    html: { id: 'html', label: 'HTML', grammar: 'markup' },
    htm: { id: 'html', label: 'HTML', grammar: 'markup' },
    xml: { id: 'xml', label: 'XML', grammar: 'markup' },
    svg: { id: 'svg', label: 'SVG', grammar: 'markup' },
    vue: { id: 'vue', label: 'Vue', grammar: 'markup' },
    svelte: { id: 'svelte', label: 'Svelte', grammar: 'markup' },
    css: { id: 'css', label: 'CSS', grammar: 'css' },
    scss: { id: 'scss', label: 'SCSS', grammar: 'css' },
    less: { id: 'less', label: 'Less', grammar: 'css' },
    md: LANG_SPECS.markdown,
    mdx: { id: 'mdx', label: 'MDX', grammar: 'markdown' },
    markdown: LANG_SPECS.markdown,
    diff: LANG_SPECS.diff,
    patch: { id: 'patch', label: 'Patch', grammar: 'diff' },
    mk: LANG_SPECS.makefile,
    proto: LANG_SPECS.proto,
    graphql: LANG_SPECS.graphql,
    gql: LANG_SPECS.graphql,
    tf: { id: 'terraform', label: 'Terraform', grammar: 'hcl' },
    hcl: LANG_SPECS.hcl,
};

const HINT_ALIASES: Record<string, CodeLanguageSpec> = {
    ...EXT_TO_SPEC,
    golang: LANG_SPECS.go,
    rust: LANG_SPECS.rust,
    typescript: LANG_SPECS.ts,
    javascript: { id: 'javascript', label: 'JavaScript', grammar: 'ts' },
    python: LANG_SPECS.python,
    py3: LANG_SPECS.python,
    kotlin: LANG_SPECS.kotlin,
    objc: LANG_SPECS.objc,
    'objective-c': LANG_SPECS.objc,
    objectivec: LANG_SPECS.objc,
    'obj-c': LANG_SPECS.objc,
    'c++': { id: 'cpp', label: 'C++', grammar: 'cpp' },
    csharp: LANG_SPECS.csharp,
    'c#': LANG_SPECS.csharp,
    ruby: LANG_SPECS.ruby,
    shell: LANG_SPECS.shell,
    shellscript: LANG_SPECS.shell,
    'shell-session': LANG_SPECS.shell,
    console: LANG_SPECS.shell,
    terminal: LANG_SPECS.shell,
    dockerfile: LANG_SPECS.dockerfile,
    docker: LANG_SPECS.dockerfile,
    makefile: LANG_SPECS.makefile,
    make: LANG_SPECS.makefile,
    protobuf: LANG_SPECS.proto,
    terraform: { id: 'terraform', label: 'Terraform', grammar: 'hcl' },
    json5: { id: 'jsonc', label: 'JSON', grammar: 'json' },
    dotenv: { id: 'env', label: 'Env', grammar: 'ini' },
    sass: { id: 'scss', label: 'SCSS', grammar: 'css' },
};

const BASENAME_TO_SPEC: Record<string, CodeLanguageSpec> = {
    dockerfile: LANG_SPECS.dockerfile,
    makefile: LANG_SPECS.makefile,
    gnumakefile: LANG_SPECS.makefile,
    '.bashrc': { id: 'bash', label: 'Bash', grammar: 'shell' },
    '.bash_profile': { id: 'bash', label: 'Bash', grammar: 'shell' },
    '.zshrc': { id: 'zsh', label: 'Zsh', grammar: 'shell' },
    '.zprofile': { id: 'zsh', label: 'Zsh', grammar: 'shell' },
    '.zshenv': { id: 'zsh', label: 'Zsh', grammar: 'shell' },
    '.profile': LANG_SPECS.shell,
    '.env': { id: 'env', label: 'Env', grammar: 'ini' },
};

export function detectCodeLanguage(
    filenameOrPath?: string | null,
    langHint?: string | null
): CodeLanguageSpec | null {
    if (langHint) {
        const cleanHint = langHint.trim().toLowerCase();
        if (cleanHint && HINT_ALIASES[cleanHint]) {
            return HINT_ALIASES[cleanHint];
        }
    }
    if (!filenameOrPath) return null;
    const trimmed = filenameOrPath.trim().replace(/\/+$/, '');
    const slash = trimmed.lastIndexOf('/');
    const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
    const lowerBase = base.toLowerCase();
    if (BASENAME_TO_SPEC[lowerBase]) {
        return BASENAME_TO_SPEC[lowerBase];
    }
    if (lowerBase.startsWith('dockerfile.')) {
        return LANG_SPECS.dockerfile;
    }
    if (lowerBase.startsWith('.env.')) {
        return { id: 'env', label: 'Env', grammar: 'ini' };
    }
    const dot = lowerBase.lastIndexOf('.');
    if (dot > 0 && dot < lowerBase.length - 1) {
        const ext = lowerBase.slice(dot + 1);
        if (EXT_TO_SPEC[ext]) {
            return EXT_TO_SPEC[ext];
        }
    }
    return null;
}

interface CStyleGrammarConfig {
    keywords: Set<string>;
    types: Set<string>;
    lineComment: '//' | '#' | 'both';
    blockComment: boolean;
    nestedBlockComment?: boolean;
    backtickString?: boolean;
    tripleQuote?: boolean;
    rustRawString?: boolean;
    rustLifetime?: boolean;
    rustAttr?: boolean;
    atDecorator?: boolean;
    cPreprocessor?: boolean;
    dollarVar?: boolean;
    charLiteral?: boolean;
    singleQuoteString?: boolean;
}

function wordSet(words: string): Set<string> {
    return new Set(words.split(/\s+/).filter(Boolean));
}

const GRAMMAR_CONFIGS: Partial<Record<GrammarKind, CStyleGrammarConfig>> = {
    go: {
        keywords: wordSet(
            'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota'
        ),
        types: wordSet(
            'any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr'
        ),
        lineComment: '//',
        blockComment: true,
        backtickString: true,
        charLiteral: true,
    },
    rust: {
        keywords: wordSet(
            'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while yield'
        ),
        types: wordSet(
            'bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize String Vec Option Result Box Arc Rc Mutex RwLock HashMap HashSet BTreeMap Path PathBuf'
        ),
        lineComment: '//',
        blockComment: true,
        nestedBlockComment: true,
        rustRawString: true,
        rustLifetime: true,
        rustAttr: true,
        charLiteral: true,
    },
    ts: {
        keywords: wordSet(
            'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let module namespace new null of override package private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield'
        ),
        types: wordSet(
            'any bigint boolean never number object string symbol unknown void Array Date Error Function Map Promise Record Readonly Partial Pick Omit Required Set RegExp HTMLElement Document Window'
        ),
        lineComment: '//',
        blockComment: true,
        backtickString: true,
        singleQuoteString: true,
        atDecorator: true,
    },
    python: {
        keywords: wordSet(
            'and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return True try while with yield self cls'
        ),
        types: wordSet(
            'bool bytes bytearray complex dict float frozenset int list memoryview object range set str tuple type Any Callable Dict Iterable List Mapping Optional Sequence Set Tuple Union'
        ),
        lineComment: '#',
        blockComment: false,
        tripleQuote: true,
        singleQuoteString: true,
        atDecorator: true,
    },
    java: {
        keywords: wordSet(
            'abstract assert break case catch class const continue default do else enum extends false final finally for goto if implements import instanceof interface native new null package private protected public record return sealed static strictfp super switch synchronized this throw throws transient true try var void volatile while yield'
        ),
        types: wordSet(
            'boolean byte char double float int long short String Object Integer Long Double Boolean List Map Set Optional Stream'
        ),
        lineComment: '//',
        blockComment: true,
        tripleQuote: true,
        charLiteral: true,
        atDecorator: true,
    },
    kotlin: {
        keywords: wordSet(
            'abstract actual annotation as break by catch class companion const constructor continue crossinline data do else enum expect external false final finally for fun get if import in infix init inline inner interface internal is lateinit noinline null object open operator out override package private protected public reified return sealed set super suspend tailrec this throw true try typealias typeof val var vararg when where while'
        ),
        types: wordSet(
            'Any Boolean Byte Char Double Float Int Long Nothing Short String Unit Array List MutableList Map MutableMap Set Pair Triple'
        ),
        lineComment: '//',
        blockComment: true,
        nestedBlockComment: true,
        tripleQuote: true,
        charLiteral: true,
        atDecorator: true,
    },
    swift: {
        keywords: wordSet(
            'actor any as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in indirect infix init inout internal is lazy let mutating nil nonisolated open operator optional override private protocol public repeat rethrows return self Self some static struct subscript super switch throw throws true try typealias var where while'
        ),
        types: wordSet(
            'Any AnyObject Array Bool Character Data Date Dictionary Double Float Int Int8 Int16 Int32 Int64 Optional Result Set String UInt URL Void'
        ),
        lineComment: '//',
        blockComment: true,
        nestedBlockComment: true,
        tripleQuote: true,
        atDecorator: true,
    },
    objc: {
        keywords: wordSet(
            'auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while YES NO nil Nil NULL self super id Class SEL IMP BOOL strong weak nonatomic atomic readonly readwrite copy assign retain nullable nonnull'
        ),
        types: wordSet(
            'void char short int long float double signed unsigned bool size_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t NSInteger NSUInteger CGFloat NSString NSArray NSDictionary NSObject NSView NSWindow NSError'
        ),
        lineComment: '//',
        blockComment: true,
        cPreprocessor: true,
        atDecorator: true,
        charLiteral: true,
    },
    cpp: {
        keywords: wordSet(
            'alignas alignof and auto break case catch class co_await co_return co_yield concept const consteval constexpr constinit const_cast continue decltype default delete do dynamic_cast else enum explicit export extern false final for friend goto if inline mutable namespace new noexcept nullptr operator override private protected public register reinterpret_cast requires return sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union using virtual volatile while'
        ),
        types: wordSet(
            'void bool char char8_t char16_t char32_t wchar_t short int long float double signed unsigned size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t string vector map unordered_map set optional variant unique_ptr shared_ptr span string_view'
        ),
        lineComment: '//',
        blockComment: true,
        cPreprocessor: true,
        charLiteral: true,
    },
    csharp: {
        keywords: wordSet(
            'abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern false finally fixed for foreach goto if implicit in interface internal is lock namespace new null operator out override params private protected public readonly record ref return sealed sizeof stackalloc static struct switch this throw true try typeof unchecked unsafe using var virtual void volatile while yield'
        ),
        types: wordSet(
            'bool byte char decimal double float int long nint nuint object sbyte short string uint ulong ushort Task List Dictionary HashSet IEnumerable'
        ),
        lineComment: '//',
        blockComment: true,
        charLiteral: true,
    },
    ruby: {
        keywords: wordSet(
            'alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor'
        ),
        types: wordSet('Array Hash String Integer Float Symbol Regexp Time File Dir IO Proc Lambda Struct'),
        lineComment: '#',
        blockComment: false,
        singleQuoteString: true,
        backtickString: true,
        dollarVar: true,
    },
    php: {
        keywords: wordSet(
            'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends false final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true try unset use var while xor yield'
        ),
        types: wordSet('bool int float string array object iterable callable mixed void never self parent'),
        lineComment: 'both',
        blockComment: true,
        singleQuoteString: true,
        dollarVar: true,
    },
    proto: {
        keywords: wordSet(
            'syntax edition package import public weak option message enum service rpc returns stream oneof map reserved repeated optional required extensions to max group true false'
        ),
        types: wordSet(
            'double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 sfixed32 sfixed64 bool string bytes'
        ),
        lineComment: '//',
        blockComment: true,
        singleQuoteString: true,
    },
    graphql: {
        keywords: wordSet(
            'query mutation subscription fragment on type interface union enum input scalar directive extend schema implements repeatable true false null'
        ),
        types: wordSet('Int Float String Boolean ID'),
        lineComment: '#',
        blockComment: false,
        tripleQuote: true,
        atDecorator: true,
        dollarVar: true,
    },
    hcl: {
        keywords: wordSet(
            'resource data variable output locals module provider terraform backend required_providers lifecycle dynamic for for_each in if else true false null'
        ),
        types: wordSet('string number bool list set map object tuple any'),
        lineComment: 'both',
        blockComment: true,
        dollarVar: true,
    },
};

const SQL_KEYWORDS = wordSet(
    'select from where join left right inner outer full cross on as and or not in is null like ilike between exists case when then else end insert into values update set delete create alter drop table index view trigger function procedure schema database primary key foreign references unique check default constraint group by order asc desc having limit offset distinct union all with recursive returning begin commit rollback transaction explain analyze vacuum grant revoke true false'
);

const SQL_TYPES = wordSet(
    'int integer smallint bigint serial bigserial numeric decimal real float double precision boolean bool char varchar text bytea date time timestamp timestamptz interval json jsonb uuid blob clob'
);

const SHELL_KEYWORDS = wordSet(
    'if then else elif fi for in do done while until case esac function select time coproc export local declare readonly typeset unset return exit break continue shift trap eval exec source set shopt alias unalias true false'
);

const DOCKERFILE_INSTRUCTIONS = wordSet(
    'from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell'
);

function isIdentStart(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (
        (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || code === 95
        || code === 36
    );
}

function isIdentPart(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (
        (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || (code >= 48 && code <= 57)
        || code === 95
        || code === 36
    );
}

function isDigit(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return code >= 48 && code <= 57;
}

function pushToken(tokens: Token[], kind: TokenKind | null, text: string): void {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) {
        prev.text += text;
    } else {
        tokens.push({ kind, text });
    }
}

function scanQuotedString(line: string, start: number, quote: string): number {
    let i = start + 1;
    while (i < line.length) {
        const ch = line[i];
        if (ch === '\\') {
            i += 2;
            continue;
        }
        if (ch === quote) {
            return i + 1;
        }
        i += 1;
    }
    return line.length;
}

function scanNumber(line: string, start: number): number {
    let i = start;
    if (line[i] === '0' && i + 1 < line.length && /[xXbBoO]/.test(line[i + 1])) {
        i += 2;
        while (i < line.length && /[0-9a-fA-F_]/.test(line[i])) i += 1;
    } else {
        while (i < line.length && /[0-9_]/.test(line[i])) i += 1;
        if (line[i] === '.' && i + 1 < line.length && isDigit(line[i + 1])) {
            i += 1;
            while (i < line.length && /[0-9_]/.test(line[i])) i += 1;
        }
        if ((line[i] === 'e' || line[i] === 'E') && i + 1 < line.length) {
            let expIdx = i + 1;
            if (line[expIdx] === '+' || line[expIdx] === '-') expIdx += 1;
            if (expIdx < line.length && isDigit(line[expIdx])) {
                i = expIdx + 1;
                while (i < line.length && /[0-9_]/.test(line[i])) i += 1;
            }
        }
    }
    // Optional numeric suffix (u32, f64, usize, n, UL, etc.)
    const suffixStart = i;
    if (i < line.length && /[a-zA-Z]/.test(line[i])) {
        while (i < line.length && /[a-zA-Z0-9_]/.test(line[i])) i += 1;
        const suffix = line.slice(suffixStart, i);
        if (!/^(?:u|i|f)(?:8|16|32|64|128|size)$|^(?:n|l|ll|u|ul|ull|f|d|m)$/i.test(suffix)) {
            i = suffixStart;
        }
    }
    return i;
}

function continueMultiLineState(
    line: string,
    state: MultiLineState,
    tokens: Token[],
    nestedBlock: boolean
): number {
    if (state.mode === 'none') return 0;

    if (state.mode === 'block_comment') {
        let i = 0;
        while (i < line.length) {
            if (nestedBlock && line[i] === '/' && line[i + 1] === '*') {
                state.depth += 1;
                i += 2;
                continue;
            }
            if (line[i] === '*' && line[i + 1] === '/') {
                state.depth -= 1;
                i += 2;
                if (state.depth <= 0) {
                    pushToken(tokens, 'tok-cmt', line.slice(0, i));
                    state.mode = 'none';
                    state.depth = 0;
                    return i;
                }
                continue;
            }
            i += 1;
        }
        pushToken(tokens, 'tok-cmt', line);
        return line.length;
    }

    if (state.mode === 'xml_comment') {
        const end = line.indexOf('-->');
        if (end >= 0) {
            pushToken(tokens, 'tok-cmt', line.slice(0, end + 3));
            state.mode = 'none';
            return end + 3;
        }
        pushToken(tokens, 'tok-cmt', line);
        return line.length;
    }

    if (state.mode === 'triple_dq' || state.mode === 'triple_sq') {
        const delim = state.mode === 'triple_dq' ? '"""' : "'''";
        let i = 0;
        while (i < line.length) {
            if (line[i] === '\\') {
                i += 2;
                continue;
            }
            if (line.startsWith(delim, i)) {
                pushToken(tokens, 'tok-str', line.slice(0, i + 3));
                state.mode = 'none';
                return i + 3;
            }
            i += 1;
        }
        pushToken(tokens, 'tok-str', line);
        return line.length;
    }

    if (state.mode === 'backtick') {
        let i = 0;
        while (i < line.length) {
            if (line[i] === '\\') {
                i += 2;
                continue;
            }
            if (line[i] === '`') {
                pushToken(tokens, 'tok-str', line.slice(0, i + 1));
                state.mode = 'none';
                return i + 1;
            }
            i += 1;
        }
        pushToken(tokens, 'tok-str', line);
        return line.length;
    }

    if (state.mode === 'rust_raw') {
        const closing = '"' + '#'.repeat(state.hashes);
        const end = line.indexOf(closing);
        if (end >= 0) {
            const stop = end + closing.length;
            pushToken(tokens, 'tok-str', line.slice(0, stop));
            state.mode = 'none';
            state.hashes = 0;
            return stop;
        }
        pushToken(tokens, 'tok-str', line);
        return line.length;
    }

    return 0;
}

function tokenizeCStyleLine(
    line: string,
    cfg: CStyleGrammarConfig,
    state: MultiLineState
): Token[] {
    const tokens: Token[] = [];
    let i = continueMultiLineState(line, state, tokens, Boolean(cfg.nestedBlockComment));
    let prevSigChar = '';

    // C/C++/ObjC preprocessor directives
    if (i === 0 && cfg.cPreprocessor && /^\s*#\s*[A-Za-z_]\w*/.test(line)) {
        const m = /^(\s*#\s*[A-Za-z_]\w*)(.*)$/.exec(line);
        if (m) {
            pushToken(tokens, 'tok-meta', m[1]);
            const rest = m[2];
            const incMatch = /^(\s*)(<[^>\n]+>|"[^"\n]+")(.*)$/.exec(rest);
            if (incMatch) {
                pushToken(tokens, null, incMatch[1]);
                pushToken(tokens, 'tok-str', incMatch[2]);
                pushToken(tokens, null, incMatch[3]);
            } else {
                pushToken(tokens, null, rest);
            }
            return tokens;
        }
    }

    while (i < line.length) {
        const ch = line[i];

        // Whitespace
        if (ch === ' ' || ch === '\t') {
            let j = i + 1;
            while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
            pushToken(tokens, null, line.slice(i, j));
            i = j;
            continue;
        }

        // Line comments
        if (
            (cfg.lineComment === '//' || cfg.lineComment === 'both')
            && ch === '/'
            && line[i + 1] === '/'
        ) {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }
        if (
            (cfg.lineComment === '#' || cfg.lineComment === 'both')
            && ch === '#'
        ) {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }

        // Block comments
        if (cfg.blockComment && ch === '/' && line[i + 1] === '*') {
            let j = i + 2;
            let depth = 1;
            while (j < line.length) {
                if (cfg.nestedBlockComment && line[j] === '/' && line[j + 1] === '*') {
                    depth += 1;
                    j += 2;
                    continue;
                }
                if (line[j] === '*' && line[j + 1] === '/') {
                    depth -= 1;
                    j += 2;
                    if (depth === 0) break;
                    continue;
                }
                j += 1;
            }
            pushToken(tokens, 'tok-cmt', line.slice(i, j));
            if (depth > 0) {
                state.mode = 'block_comment';
                state.depth = depth;
            }
            i = j;
            continue;
        }

        // Rust attributes: #[...] or #![...]
        if (cfg.rustAttr && ch === '#' && (line[i + 1] === '[' || (line[i + 1] === '!' && line[i + 2] === '['))) {
            let j = i + (line[i + 1] === '!' ? 3 : 2);
            let bracketDepth = 1;
            while (j < line.length && bracketDepth > 0) {
                if (line[j] === '[') bracketDepth += 1;
                else if (line[j] === ']') bracketDepth -= 1;
                j += 1;
            }
            pushToken(tokens, 'tok-meta', line.slice(i, j));
            i = j;
            continue;
        }

        // @decorators / @attributes / ObjC @interface
        if (cfg.atDecorator && ch === '@' && i + 1 < line.length && /[A-Za-z_]/.test(line[i + 1])) {
            let j = i + 2;
            while (j < line.length && /[A-Za-z0-9_.]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-meta', line.slice(i, j));
            prevSigChar = '@';
            i = j;
            continue;
        }

        // Rust raw string: r"..." or r#"..."# (or br#"..."#)
        if (cfg.rustRawString && (ch === 'r' || (ch === 'b' && line[i + 1] === 'r'))) {
            let probe = ch === 'b' ? i + 2 : i + 1;
            let hashes = 0;
            while (probe < line.length && line[probe] === '#') {
                hashes += 1;
                probe += 1;
            }
            if (line[probe] === '"') {
                const closing = '"' + '#'.repeat(hashes);
                const end = line.indexOf(closing, probe + 1);
                if (end >= 0) {
                    const stop = end + closing.length;
                    pushToken(tokens, 'tok-str', line.slice(i, stop));
                    i = stop;
                } else {
                    pushToken(tokens, 'tok-str', line.slice(i));
                    state.mode = 'rust_raw';
                    state.hashes = hashes;
                    break;
                }
                prevSigChar = '"';
                continue;
            }
        }

        // Triple-quoted strings (Python/Swift/Kotlin/Java/GraphQL)
        if (cfg.tripleQuote && (line.startsWith('"""', i) || (cfg.singleQuoteString && line.startsWith("'''", i)))) {
            const delim = line.slice(i, i + 3);
            let j = i + 3;
            let closed = false;
            while (j < line.length) {
                if (line[j] === '\\') {
                    j += 2;
                    continue;
                }
                if (line.startsWith(delim, j)) {
                    j += 3;
                    closed = true;
                    break;
                }
                j += 1;
            }
            pushToken(tokens, 'tok-str', line.slice(i, j));
            if (!closed) {
                state.mode = delim === '"""' ? 'triple_dq' : 'triple_sq';
            }
            prevSigChar = '"';
            i = j;
            continue;
        }

        // Backtick strings (Go raw / JS template / Ruby)
        if (cfg.backtickString && ch === '`') {
            let j = i + 1;
            let closed = false;
            while (j < line.length) {
                if (line[j] === '\\') {
                    j += 2;
                    continue;
                }
                if (line[j] === '`') {
                    j += 1;
                    closed = true;
                    break;
                }
                j += 1;
            }
            pushToken(tokens, 'tok-str', line.slice(i, j));
            if (!closed) {
                state.mode = 'backtick';
            }
            prevSigChar = '`';
            i = j;
            continue;
        }

        // Double-quoted strings
        if (ch === '"') {
            const end = scanQuotedString(line, i, '"');
            pushToken(tokens, 'tok-str', line.slice(i, end));
            prevSigChar = '"';
            i = end;
            continue;
        }

        // Single-quoted strings, char literals, or Rust lifetimes
        if (ch === "'") {
            if (cfg.singleQuoteString) {
                const end = scanQuotedString(line, i, "'");
                pushToken(tokens, 'tok-str', line.slice(i, end));
                prevSigChar = "'";
                i = end;
                continue;
            }
            if (cfg.charLiteral) {
                // Match char literal like 'a', '\n', '\x7f', '\u{1F600}'
                const charMatch = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^'\\])'/.exec(line.slice(i));
                if (charMatch) {
                    pushToken(tokens, 'tok-str', charMatch[0]);
                    prevSigChar = "'";
                    i += charMatch[0].length;
                    continue;
                }
            }
            if (cfg.rustLifetime && i + 1 < line.length && /[A-Za-z_]/.test(line[i + 1])) {
                let j = i + 2;
                while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
                pushToken(tokens, 'tok-meta', line.slice(i, j));
                prevSigChar = "'";
                i = j;
                continue;
            }
        }

        // $variable (PHP / Ruby / GraphQL / HCL)
        if (cfg.dollarVar && ch === '$' && i + 1 < line.length && /[A-Za-z_]/.test(line[i + 1])) {
            let j = i + 2;
            while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-attr', line.slice(i, j));
            prevSigChar = '$';
            i = j;
            continue;
        }

        // Numbers
        if (isDigit(ch) || (ch === '.' && i + 1 < line.length && isDigit(line[i + 1]))) {
            const end = scanNumber(line, i);
            pushToken(tokens, 'tok-num', line.slice(i, end));
            prevSigChar = '0';
            i = end;
            continue;
        }

        // Identifiers, keywords, types, functions, properties
        if (isIdentStart(ch)) {
            let j = i + 1;
            while (j < line.length && isIdentPart(line[j])) j += 1;
            const word = line.slice(i, j);
            let lookahead = j;
            while (lookahead < line.length && (line[lookahead] === ' ' || line[lookahead] === '\t')) {
                lookahead += 1;
            }
            const nextCh = line[lookahead] || '';

            let kind: TokenKind | null = null;
            if (cfg.keywords.has(word)) {
                kind = 'tok-kw';
            } else if (cfg.types.has(word)) {
                kind = 'tok-type';
            } else if (nextCh === '(' || (cfg.rustAttr && nextCh === '!' && line[lookahead + 1] === '(')) {
                kind = 'tok-fn';
            } else if (prevSigChar === '.') {
                kind = 'tok-prop';
            } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) {
                kind = 'tok-type';
            } else if (/^[A-Z][A-Z0-9_]{2,}$/.test(word)) {
                kind = 'tok-attr';
            }
            pushToken(tokens, kind, word);
            prevSigChar = 'a';
            i = j;
            continue;
        }

        // Operators
        if (/[=<>!+\-*/%&|^~?:.]/.test(ch)) {
            pushToken(tokens, 'tok-op', ch);
            prevSigChar = ch;
            i += 1;
            continue;
        }

        pushToken(tokens, null, ch);
        prevSigChar = ch;
        i += 1;
    }

    return tokens;
}

function tokenizeJsonLine(line: string, state: MultiLineState): Token[] {
    const tokens: Token[] = [];
    let i = continueMultiLineState(line, state, tokens, false);

    while (i < line.length) {
        const ch = line[i];
        if (ch === ' ' || ch === '\t') {
            let j = i + 1;
            while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
            pushToken(tokens, null, line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '/' && line[i + 1] === '/') {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }
        if (ch === '/' && line[i + 1] === '*') {
            const end = line.indexOf('*/', i + 2);
            if (end >= 0) {
                pushToken(tokens, 'tok-cmt', line.slice(i, end + 2));
                i = end + 2;
            } else {
                pushToken(tokens, 'tok-cmt', line.slice(i));
                state.mode = 'block_comment';
                state.depth = 1;
                break;
            }
            continue;
        }
        if (ch === '"') {
            const end = scanQuotedString(line, i, '"');
            let look = end;
            while (look < line.length && (line[look] === ' ' || line[look] === '\t')) look += 1;
            const kind: TokenKind = line[look] === ':' ? 'tok-prop' : 'tok-str';
            pushToken(tokens, kind, line.slice(i, end));
            i = end;
            continue;
        }
        if (ch === '-' || isDigit(ch)) {
            if (ch === '-' && (i + 1 >= line.length || !isDigit(line[i + 1]))) {
                pushToken(tokens, 'tok-op', ch);
                i += 1;
                continue;
            }
            const end = scanNumber(line, ch === '-' ? i + 1 : i);
            pushToken(tokens, 'tok-num', line.slice(i, end));
            i = end;
            continue;
        }
        if (isIdentStart(ch)) {
            let j = i + 1;
            while (j < line.length && isIdentPart(line[j])) j += 1;
            const word = line.slice(i, j);
            pushToken(
                tokens,
                word === 'true' || word === 'false' || word === 'null' ? 'tok-kw' : null,
                word
            );
            i = j;
            continue;
        }
        if (ch === ':') {
            pushToken(tokens, 'tok-op', ch);
            i += 1;
            continue;
        }
        pushToken(tokens, null, ch);
        i += 1;
    }
    return tokens;
}

function tokenizeYamlValue(text: string, tokens: Token[]): void {
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === ' ' || ch === '\t') {
            let j = i + 1;
            while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j += 1;
            pushToken(tokens, null, text.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
            pushToken(tokens, 'tok-cmt', text.slice(i));
            return;
        }
        if (ch === '"' || ch === "'") {
            const end = scanQuotedString(text, i, ch);
            pushToken(tokens, 'tok-str', text.slice(i, end));
            i = end;
            continue;
        }
        if ((ch === '&' || ch === '*') && i + 1 < text.length && /[A-Za-z0-9_-]/.test(text[i + 1])) {
            let j = i + 2;
            while (j < text.length && /[A-Za-z0-9_-]/.test(text[j])) j += 1;
            pushToken(tokens, 'tok-meta', text.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '!' && i + 1 < text.length && !/\s/.test(text[i + 1])) {
            let j = i + 1;
            while (j < text.length && !/\s/.test(text[j])) j += 1;
            pushToken(tokens, 'tok-type', text.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '|' || ch === '>' || ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === ',') {
            pushToken(tokens, 'tok-op', ch);
            i += 1;
            continue;
        }
        // Scan bare scalar word up to whitespace or comment/delimiter
        let j = i;
        while (j < text.length && !/[\s,[\]{}]/.test(text[j])) {
            if (text[j] === '#' && j > i && /\s/.test(text[j - 1])) break;
            j += 1;
        }
        const word = text.slice(i, j);
        if (/^(?:true|false|null|~|yes|no|on|off)$/i.test(word)) {
            pushToken(tokens, 'tok-kw', word);
        } else if (/^-?(?:0x[0-9a-fA-F]+|0o[0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(word)) {
            pushToken(tokens, 'tok-num', word);
        } else {
            pushToken(tokens, 'tok-str', word);
        }
        i = j;
    }
}

function tokenizeYamlLine(line: string): Token[] {
    const tokens: Token[] = [];
    const trimmed = line.trim();
    if (!trimmed) {
        pushToken(tokens, null, line);
        return tokens;
    }
    if (trimmed.startsWith('#')) {
        pushToken(tokens, 'tok-cmt', line);
        return tokens;
    }
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(trimmed)) {
        pushToken(tokens, 'tok-meta', line);
        return tokens;
    }

    const keyMatch = /^(\s*)(-\s+)?([^:#\n"'][^:\n]*?|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')(\s*:)(.*)$/.exec(line);
    if (keyMatch) {
        pushToken(tokens, null, keyMatch[1]);
        if (keyMatch[2]) pushToken(tokens, 'tok-op', keyMatch[2]);
        pushToken(tokens, 'tok-prop', keyMatch[3]);
        pushToken(tokens, 'tok-op', keyMatch[4]);
        tokenizeYamlValue(keyMatch[5], tokens);
        return tokens;
    }

    const listMatch = /^(\s*)(-\s+)(.*)$/.exec(line);
    if (listMatch) {
        pushToken(tokens, null, listMatch[1]);
        pushToken(tokens, 'tok-op', listMatch[2]);
        tokenizeYamlValue(listMatch[3], tokens);
        return tokens;
    }

    tokenizeYamlValue(line, tokens);
    return tokens;
}

function tokenizeIniOrTomlLine(line: string, isToml: boolean): Token[] {
    const tokens: Token[] = [];
    const trimmed = line.trim();
    if (!trimmed) {
        pushToken(tokens, null, line);
        return tokens;
    }
    if (trimmed.startsWith('#') || (!isToml && trimmed.startsWith(';'))) {
        pushToken(tokens, 'tok-cmt', line);
        return tokens;
    }
    if (/^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*)?$/.test(line)) {
        const m = /^(\s*)(\[{1,2}[^\]]+\]{1,2})(.*)$/.exec(line);
        if (m) {
            pushToken(tokens, null, m[1]);
            pushToken(tokens, 'tok-tag', m[2]);
            if (m[3]) pushToken(tokens, 'tok-cmt', m[3]);
            return tokens;
        }
    }
    const kv = /^(\s*)(export\s+)?([^=#;\n]+?)(\s*=\s*)(.*)$/.exec(line);
    if (kv) {
        pushToken(tokens, null, kv[1]);
        if (kv[2]) pushToken(tokens, 'tok-kw', kv[2]);
        pushToken(tokens, 'tok-prop', kv[3]);
        pushToken(tokens, 'tok-op', kv[4]);
        tokenizeYamlValue(kv[5], tokens);
        return tokens;
    }
    pushToken(tokens, null, line);
    return tokens;
}

function tokenizeMarkupLine(line: string, state: MultiLineState): Token[] {
    const tokens: Token[] = [];
    let i = continueMultiLineState(line, state, tokens, false);

    while (i < line.length) {
        if (line.startsWith('<!--', i)) {
            const end = line.indexOf('-->', i + 4);
            if (end >= 0) {
                pushToken(tokens, 'tok-cmt', line.slice(i, end + 3));
                i = end + 3;
            } else {
                pushToken(tokens, 'tok-cmt', line.slice(i));
                state.mode = 'xml_comment';
                break;
            }
            continue;
        }
        if (line.startsWith('<!', i) || line.startsWith('<?', i)) {
            const end = line.indexOf('>', i + 2);
            const stop = end >= 0 ? end + 1 : line.length;
            pushToken(tokens, 'tok-meta', line.slice(i, stop));
            i = stop;
            continue;
        }
        if (line[i] === '<' && i + 1 < line.length && /[A-Za-z/]/.test(line[i + 1])) {
            const isClose = line[i + 1] === '/';
            pushToken(tokens, 'tok-op', isClose ? '</' : '<');
            i += isClose ? 2 : 1;
            let nameEnd = i;
            while (nameEnd < line.length && /[A-Za-z0-9:_-]/.test(line[nameEnd])) nameEnd += 1;
            if (nameEnd > i) {
                pushToken(tokens, 'tok-tag', line.slice(i, nameEnd));
                i = nameEnd;
            }
            while (i < line.length) {
                const ch = line[i];
                if (ch === '>') {
                    pushToken(tokens, 'tok-op', '>');
                    i += 1;
                    break;
                }
                if (ch === '/' && line[i + 1] === '>') {
                    pushToken(tokens, 'tok-op', '/>');
                    i += 2;
                    break;
                }
                if (ch === ' ' || ch === '\t') {
                    let j = i + 1;
                    while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
                    pushToken(tokens, null, line.slice(i, j));
                    i = j;
                    continue;
                }
                if (ch === '"' || ch === "'") {
                    const end = scanQuotedString(line, i, ch);
                    pushToken(tokens, 'tok-str', line.slice(i, end));
                    i = end;
                    continue;
                }
                if (ch === '=') {
                    pushToken(tokens, 'tok-op', '=');
                    i += 1;
                    continue;
                }
                let attrEnd = i;
                while (attrEnd < line.length && !/[\s=/>"']/.test(line[attrEnd])) attrEnd += 1;
                if (attrEnd > i) {
                    pushToken(tokens, 'tok-attr', line.slice(i, attrEnd));
                    i = attrEnd;
                } else {
                    pushToken(tokens, null, ch);
                    i += 1;
                }
            }
            continue;
        }
        const nextTag = line.indexOf('<', i + 1);
        const stop = nextTag >= 0 ? nextTag : line.length;
        pushToken(tokens, null, line.slice(i, stop));
        i = stop;
    }
    return tokens;
}

function tokenizeCssLine(line: string, state: MultiLineState): Token[] {
    const tokens: Token[] = [];
    let i = continueMultiLineState(line, state, tokens, false);

    while (i < line.length) {
        const ch = line[i];
        if (ch === ' ' || ch === '\t') {
            let j = i + 1;
            while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
            pushToken(tokens, null, line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '/' && line[i + 1] === '*') {
            const end = line.indexOf('*/', i + 2);
            if (end >= 0) {
                pushToken(tokens, 'tok-cmt', line.slice(i, end + 2));
                i = end + 2;
            } else {
                pushToken(tokens, 'tok-cmt', line.slice(i));
                state.mode = 'block_comment';
                state.depth = 1;
                break;
            }
            continue;
        }
        if (ch === '/' && line[i + 1] === '/') {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }
        if (ch === '"' || ch === "'") {
            const end = scanQuotedString(line, i, ch);
            pushToken(tokens, 'tok-str', line.slice(i, end));
            i = end;
            continue;
        }
        if (ch === '@' && i + 1 < line.length && /[A-Za-z-]/.test(line[i + 1])) {
            let j = i + 2;
            while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-kw', line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '!' && line.slice(i).startsWith('!important')) {
            pushToken(tokens, 'tok-kw', '!important');
            i += 10;
            continue;
        }
        if (ch === '-' && line[i + 1] === '-') {
            let j = i + 2;
            while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-attr', line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '#' && i + 1 < line.length && /[0-9a-fA-F]/.test(line[i + 1])) {
            let j = i + 1;
            while (j < line.length && /[0-9a-fA-F]/.test(line[j])) j += 1;
            const hexLen = j - i - 1;
            pushToken(tokens, hexLen === 3 || hexLen === 4 || hexLen === 6 || hexLen === 8 ? 'tok-num' : 'tok-tag', line.slice(i, j));
            i = j;
            continue;
        }
        if (isDigit(ch) || (ch === '.' && i + 1 < line.length && isDigit(line[i + 1]))) {
            let j = scanNumber(line, i);
            while (j < line.length && /[a-zA-Z%]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-num', line.slice(i, j));
            i = j;
            continue;
        }
        if (/[A-Za-z_-]/.test(ch)) {
            let j = i + 1;
            while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
            const word = line.slice(i, j);
            let look = j;
            while (look < line.length && (line[look] === ' ' || line[look] === '\t')) look += 1;
            if (line[look] === '(') {
                pushToken(tokens, 'tok-fn', word);
            } else if (line[look] === ':' && line[look + 1] !== ':') {
                pushToken(tokens, 'tok-prop', word);
            } else {
                pushToken(tokens, null, word);
            }
            i = j;
            continue;
        }
        if (ch === '.' && i + 1 < line.length && /[A-Za-z_-]/.test(line[i + 1])) {
            let j = i + 2;
            while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-tag', line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === ':' || ch === ';' || ch === '{' || ch === '}') {
            pushToken(tokens, 'tok-op', ch);
            i += 1;
            continue;
        }
        pushToken(tokens, null, ch);
        i += 1;
    }
    return tokens;
}

function tokenizeShellLine(line: string, isDockerfile: boolean): Token[] {
    const tokens: Token[] = [];
    const trimmed = line.trim();
    if (trimmed.startsWith('#!')) {
        pushToken(tokens, 'tok-meta', line);
        return tokens;
    }
    if (trimmed.startsWith('#')) {
        pushToken(tokens, 'tok-cmt', line);
        return tokens;
    }

    let i = 0;
    let atCommandStart = true;

    while (i < line.length) {
        const ch = line[i];
        if (ch === ' ' || ch === '\t') {
            let j = i + 1;
            while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
            pushToken(tokens, null, line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const end = scanQuotedString(line, i, ch);
            pushToken(tokens, 'tok-str', line.slice(i, end));
            atCommandStart = false;
            i = end;
            continue;
        }
        if (ch === '$') {
            let j = i + 1;
            if (line[j] === '{') {
                const close = line.indexOf('}', j + 1);
                j = close >= 0 ? close + 1 : line.length;
            } else if (line[j] === '(') {
                j += 1;
            } else if (j < line.length && /[A-Za-z0-9_?*@#!-]/.test(line[j])) {
                j += 1;
                while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
            }
            pushToken(tokens, 'tok-attr', line.slice(i, j));
            atCommandStart = false;
            i = j;
            continue;
        }
        if (ch === '|' || ch === '&' || ch === ';' || ch === '>' || ch === '<') {
            pushToken(tokens, 'tok-op', ch);
            atCommandStart = ch === '|' || ch === '&' || ch === ';';
            i += 1;
            continue;
        }
        if (ch === '-' && i + 1 < line.length && /[A-Za-z0-9-]/.test(line[i + 1]) && (i === 0 || /\s/.test(line[i - 1]))) {
            let j = i + 1;
            while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
            pushToken(tokens, 'tok-prop', line.slice(i, j));
            atCommandStart = false;
            i = j;
            continue;
        }
        if (isDigit(ch) && (i === 0 || /[\s=]/.test(line[i - 1]))) {
            const end = scanNumber(line, i);
            if (end === line.length || /[\s;|&<>)]/.test(line[end])) {
                pushToken(tokens, 'tok-num', line.slice(i, end));
                atCommandStart = false;
                i = end;
                continue;
            }
        }
        if (/[A-Za-z_]/.test(ch)) {
            let j = i + 1;
            while (j < line.length && /[A-Za-z0-9_.-]/.test(line[j])) j += 1;
            const word = line.slice(i, j);
            if (line[j] === '=' && !word.includes('.') && !word.includes('-')) {
                pushToken(tokens, 'tok-prop', word);
                pushToken(tokens, 'tok-op', '=');
                atCommandStart = false;
                i = j + 1;
                continue;
            }
            if (isDockerfile && atCommandStart && DOCKERFILE_INSTRUCTIONS.has(word.toLowerCase())) {
                pushToken(tokens, 'tok-kw', word);
            } else if (SHELL_KEYWORDS.has(word)) {
                pushToken(tokens, 'tok-kw', word);
            } else if (atCommandStart) {
                pushToken(tokens, 'tok-fn', word);
            } else {
                pushToken(tokens, null, word);
            }
            atCommandStart = false;
            i = j;
            continue;
        }
        pushToken(tokens, null, ch);
        atCommandStart = false;
        i += 1;
    }
    return tokens;
}

function tokenizeSqlLine(line: string, state: MultiLineState): Token[] {
    const tokens: Token[] = [];
    let i = continueMultiLineState(line, state, tokens, false);

    while (i < line.length) {
        const ch = line[i];
        if (ch === ' ' || ch === '\t') {
            let j = i + 1;
            while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
            pushToken(tokens, null, line.slice(i, j));
            i = j;
            continue;
        }
        if (ch === '-' && line[i + 1] === '-') {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }
        if (ch === '/' && line[i + 1] === '*') {
            const end = line.indexOf('*/', i + 2);
            if (end >= 0) {
                pushToken(tokens, 'tok-cmt', line.slice(i, end + 2));
                i = end + 2;
            } else {
                pushToken(tokens, 'tok-cmt', line.slice(i));
                state.mode = 'block_comment';
                state.depth = 1;
                break;
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            const end = scanQuotedString(line, i, ch);
            pushToken(tokens, ch === "'" ? 'tok-str' : 'tok-prop', line.slice(i, end));
            i = end;
            continue;
        }
        if (isDigit(ch)) {
            const end = scanNumber(line, i);
            pushToken(tokens, 'tok-num', line.slice(i, end));
            i = end;
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            let j = i + 1;
            while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
            const word = line.slice(i, j);
            const lower = word.toLowerCase();
            if (SQL_KEYWORDS.has(lower)) {
                pushToken(tokens, 'tok-kw', word);
            } else if (SQL_TYPES.has(lower)) {
                pushToken(tokens, 'tok-type', word);
            } else if (line[j] === '(') {
                pushToken(tokens, 'tok-fn', word);
            } else {
                pushToken(tokens, null, word);
            }
            i = j;
            continue;
        }
        if (/[=<>!+\-*/%]/.test(ch)) {
            pushToken(tokens, 'tok-op', ch);
            i += 1;
            continue;
        }
        pushToken(tokens, null, ch);
        i += 1;
    }
    return tokens;
}

function tokenizeDiffLine(line: string): { tokens: Token[]; diffKind: 'add' | 'del' | 'hdr' | null } {
    if (
        line.startsWith('+++ ')
        || line.startsWith('--- ')
        || line.startsWith('diff --git ')
        || line.startsWith('index ')
        || line.startsWith('@@ ')
    ) {
        return { tokens: [{ kind: 'tok-diff-hdr', text: line }], diffKind: 'hdr' };
    }
    if (line.startsWith('+')) {
        return { tokens: [{ kind: 'tok-diff-add', text: line }], diffKind: 'add' };
    }
    if (line.startsWith('-')) {
        return { tokens: [{ kind: 'tok-diff-del', text: line }], diffKind: 'del' };
    }
    return { tokens: [{ kind: null, text: line }], diffKind: null };
}

function tokenizeMakefileLine(line: string): Token[] {
    const tokens: Token[] = [];
    if (line.trim().startsWith('#')) {
        pushToken(tokens, 'tok-cmt', line);
        return tokens;
    }
    const targetMatch = /^([A-Za-z0-9_./%-]+)(\s*:(?!=))(.*)$/.exec(line);
    if (targetMatch && !line.startsWith('\t')) {
        pushToken(tokens, targetMatch[1].startsWith('.') ? 'tok-meta' : 'tok-fn', targetMatch[1]);
        pushToken(tokens, 'tok-op', targetMatch[2]);
        pushToken(tokens, null, targetMatch[3]);
        return tokens;
    }
    let i = 0;
    while (i < line.length) {
        if (line[i] === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
            pushToken(tokens, 'tok-cmt', line.slice(i));
            break;
        }
        if (line[i] === '$' && (line[i + 1] === '(' || line[i + 1] === '{')) {
            const closeChar = line[i + 1] === '(' ? ')' : '}';
            const end = line.indexOf(closeChar, i + 2);
            const stop = end >= 0 ? end + 1 : line.length;
            pushToken(tokens, 'tok-attr', line.slice(i, stop));
            i = stop;
            continue;
        }
        if (line[i] === '$' && i + 1 < line.length && /[@<^?*+]/.test(line[i + 1])) {
            pushToken(tokens, 'tok-attr', line.slice(i, i + 2));
            i += 2;
            continue;
        }
        if (line[i] === '"' || line[i] === "'") {
            const end = scanQuotedString(line, i, line[i]);
            pushToken(tokens, 'tok-str', line.slice(i, end));
            i = end;
            continue;
        }
        pushToken(tokens, null, line[i]);
        i += 1;
    }
    return tokens;
}

function tokenizeMarkdownLine(line: string): Token[] {
    const tokens: Token[] = [];
    const trimmed = line.trim();
    if (/^#{1,6}\s/.test(trimmed)) {
        pushToken(tokens, 'tok-tag', line);
        return tokens;
    }
    if (/^```/.test(trimmed)) {
        pushToken(tokens, 'tok-meta', line);
        return tokens;
    }
    if (/^>\s?/.test(trimmed)) {
        pushToken(tokens, 'tok-cmt', line);
        return tokens;
    }
    const listPrefix = /^(\s*(?:[-*+]|\d+\.)\s+)(.*)$/.exec(line);
    let body = line;
    if (listPrefix) {
        pushToken(tokens, 'tok-op', listPrefix[1]);
        body = listPrefix[2];
    }
    const inlineRe = /`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)/g;
    let cursor = 0;
    let m: RegExpExecArray | null;
    while ((m = inlineRe.exec(body)) !== null) {
        if (m.index > cursor) {
            pushToken(tokens, null, body.slice(cursor, m.index));
        }
        const match = m[0];
        if (match.startsWith('`')) {
            pushToken(tokens, 'tok-str', match);
        } else if (match.startsWith('**')) {
            pushToken(tokens, 'tok-kw', match);
        } else {
            pushToken(tokens, 'tok-fn', match);
        }
        cursor = m.index + match.length;
    }
    if (cursor < body.length) {
        pushToken(tokens, null, body.slice(cursor));
    }
    return tokens;
}

function tokenizeLineByGrammar(
    line: string,
    grammar: GrammarKind,
    state: MultiLineState
): { tokens: Token[]; diffKind?: 'add' | 'del' | 'hdr' | null } {
    switch (grammar) {
        case 'diff':
            return tokenizeDiffLine(line);
        case 'json':
            return { tokens: tokenizeJsonLine(line, state) };
        case 'yaml':
            return { tokens: tokenizeYamlLine(line) };
        case 'toml':
            return { tokens: tokenizeIniOrTomlLine(line, true) };
        case 'ini':
            return { tokens: tokenizeIniOrTomlLine(line, false) };
        case 'markup':
            return { tokens: tokenizeMarkupLine(line, state) };
        case 'css':
            return { tokens: tokenizeCssLine(line, state) };
        case 'shell':
            return { tokens: tokenizeShellLine(line, false) };
        case 'dockerfile':
            return { tokens: tokenizeShellLine(line, true) };
        case 'sql':
            return { tokens: tokenizeSqlLine(line, state) };
        case 'makefile':
            return { tokens: tokenizeMakefileLine(line) };
        case 'markdown':
            return { tokens: tokenizeMarkdownLine(line) };
        default: {
            const cfg = GRAMMAR_CONFIGS[grammar];
            if (!cfg) return { tokens: [{ kind: null, text: line }] };
            return { tokens: tokenizeCStyleLine(line, cfg, state) };
        }
    }
}

function appendTokensToElement(target: HTMLElement, tokens: Token[]): void {
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (!tok.text) continue;
        if (!tok.kind) {
            target.append(document.createTextNode(tok.text));
        } else {
            const span = document.createElement('span');
            span.className = tok.kind;
            span.textContent = tok.text;
            target.append(span);
        }
    }
}

export interface HighlightCodeViewOptions {
    filename?: string | null;
    langHint?: string | null;
    wrap?: boolean;
}

export interface HighlightedCodeViewResult {
    el: HTMLDivElement;
    language: CodeLanguageSpec | null;
    lineCount: number;
    highlightCapped: boolean;
}

export function renderHighlightedCodeView(
    source: string,
    opts: HighlightCodeViewOptions = {}
): HighlightedCodeViewResult {
    const normalized = source.replace(/\r\n?/g, '\n');
    const lines = normalized.length === 0 ? [''] : normalized.split('\n');
    // Remove single trailing empty line if file ends with newline (standard editor display)
    if (lines.length > 1 && lines[lines.length - 1] === '') {
        lines.pop();
    }

    const language = detectCodeLanguage(opts.filename, opts.langHint);
    const viewer = document.createElement('div');
    viewer.className = 'term-code-viewer';
    viewer.dataset.wrap = String(opts.wrap !== false);
    if (language) {
        viewer.dataset.lang = language.id;
    }

    const gutterDigits = Math.max(2, String(lines.length).length);
    viewer.style.setProperty('--term-code-gutter-ch', String(gutterDigits));

    const state: MultiLineState = { mode: 'none', depth: 0, hashes: 0 };
    const frag = document.createDocumentFragment();
    let byteOffset = 0;
    let highlightCapped = false;

    for (let idx = 0; idx < lines.length; idx++) {
        const lineText = lines[idx];
        const lineNo = idx + 1;
        const row = document.createElement('div');
        row.className = 'term-code-line';
        row.dataset.line = String(lineNo);

        const ln = document.createElement('span');
        ln.className = 'term-code-ln';
        ln.setAttribute('aria-hidden', 'true');
        ln.textContent = String(lineNo);

        const src = document.createElement('span');
        src.className = 'term-code-src';

        const withinCap = idx < MAX_HIGHLIGHT_LINES && byteOffset < MAX_HIGHLIGHT_BYTES;
        if (language && withinCap) {
            const { tokens, diffKind } = tokenizeLineByGrammar(lineText, language.grammar, state);
            if (diffKind) {
                row.dataset.diff = diffKind;
            }
            if (tokens.length > 0 && (tokens.length > 1 || tokens[0].text.length > 0)) {
                appendTokensToElement(src, tokens);
            } else {
                src.textContent = '\n';
            }
        } else {
            if (language && !withinCap) {
                highlightCapped = true;
            }
            src.textContent = lineText.length > 0 ? lineText : '\n';
        }

        byteOffset += lineText.length + 1;
        row.append(ln, src);
        frag.append(row);
    }

    viewer.append(frag);
    return {
        el: viewer,
        language,
        lineCount: lines.length,
        highlightCapped,
    };
}

export function renderHighlightedMarkdownCode(
    codeEl: HTMLElement,
    source: string,
    langHint?: string | null
): void {
    const language = detectCodeLanguage(langHint, langHint);
    if (!language || source.length > MAX_HIGHLIGHT_BYTES) {
        codeEl.textContent = source;
        return;
    }
    codeEl.dataset.lang = language.id;
    const normalized = source.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    if (lines.length > MAX_HIGHLIGHT_LINES) {
        codeEl.textContent = source;
        return;
    }
    const state: MultiLineState = { mode: 'none', depth: 0, hashes: 0 };
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i++) {
        const { tokens } = tokenizeLineByGrammar(lines[i], language.grammar, state);
        for (let t = 0; t < tokens.length; t++) {
            const tok = tokens[t];
            if (!tok.text) continue;
            if (!tok.kind) {
                frag.append(document.createTextNode(tok.text));
            } else {
                const span = document.createElement('span');
                span.className = tok.kind;
                span.textContent = tok.text;
                frag.append(span);
            }
        }
        if (i < lines.length - 1) {
            frag.append(document.createTextNode('\n'));
        }
    }
    codeEl.replaceChildren(frag);
}
