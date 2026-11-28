#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SExpr {
    Atom(String),
    List(Vec<SExpr>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub line: usize,
    pub column: usize,
    pub message: String,
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "line {}, column {}: {}",
            self.line, self.column, self.message
        )
    }
}

impl std::error::Error for ParseError {}

struct Parser {
    input: Vec<char>,
    position: usize,
    line: usize,
    column: usize,
}

impl Parser {
    fn new(input: &str) -> Self {
        Self {
            input: input.chars().collect(),
            position: 0,
            line: 1,
            column: 1,
        }
    }

    fn peek(&self) -> Option<char> {
        self.input.get(self.position).copied()
    }

    fn bump(&mut self) -> Option<char> {
        let character = self.peek()?;
        self.position += 1;
        if character == '\n' {
            self.line += 1;
            self.column = 1;
        } else {
            self.column += 1;
        }
        Some(character)
    }

    fn skip_ignored(&mut self) {
        loop {
            while self.peek().is_some_and(char::is_whitespace) {
                self.bump();
            }
            if matches!(self.peek(), Some(';' | '#')) {
                while self.peek().is_some_and(|character| character != '\n') {
                    self.bump();
                }
                continue;
            }
            break;
        }
    }

    fn error(&self, message: impl Into<String>) -> ParseError {
        ParseError {
            line: self.line,
            column: self.column,
            message: message.into(),
        }
    }

    fn parse(mut self) -> Result<Vec<SExpr>, ParseError> {
        let mut forms = Vec::new();
        loop {
            self.skip_ignored();
            if self.peek().is_none() {
                return Ok(forms);
            }
            forms.push(self.parse_value()?);
        }
    }

    fn parse_value(&mut self) -> Result<SExpr, ParseError> {
        match self.peek() {
            Some('(') => self.parse_list(),
            Some(')') => Err(self.error("unexpected closing parenthesis")),
            Some('"') => self.parse_string(),
            Some(_) => self.parse_atom(),
            None => Err(self.error("unexpected end of input")),
        }
    }

    fn parse_list(&mut self) -> Result<SExpr, ParseError> {
        self.bump();
        let mut items = Vec::new();
        loop {
            self.skip_ignored();
            match self.peek() {
                Some(')') => {
                    self.bump();
                    return Ok(SExpr::List(items));
                }
                None => return Err(self.error("unclosed list")),
                _ => items.push(self.parse_value()?),
            }
        }
    }

    fn parse_string(&mut self) -> Result<SExpr, ParseError> {
        let opening = (self.line, self.column);
        self.bump();
        let mut value = String::new();
        loop {
            let Some(character) = self.bump() else {
                return Err(ParseError {
                    line: opening.0,
                    column: opening.1,
                    message: "unterminated quoted string".into(),
                });
            };
            match character {
                '"' => return Ok(SExpr::Atom(value)),
                '\\' => {
                    let Some(escaped) = self.bump() else {
                        return Err(ParseError {
                            line: opening.0,
                            column: opening.1,
                            message: "unterminated escape sequence".into(),
                        });
                    };
                    match escaped {
                        'n' => value.push('\n'),
                        'r' => value.push('\r'),
                        't' => value.push('\t'),
                        other => value.push(other),
                    }
                }
                other => value.push(other),
            }
        }
    }

    fn parse_atom(&mut self) -> Result<SExpr, ParseError> {
        let mut value = String::new();
        while let Some(character) = self.peek() {
            if character.is_whitespace() || matches!(character, '(' | ')' | ';' | '#') {
                break;
            }
            value.push(character);
            self.bump();
        }
        if value.is_empty() {
            return Err(self.error("expected atom"));
        }
        Ok(SExpr::Atom(value))
    }
}

pub fn parse_sexpr(input: &str) -> Result<Vec<SExpr>, ParseError> {
    Parser::new(input).parse()
}
